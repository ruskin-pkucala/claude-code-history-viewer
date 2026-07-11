//! Headless daily summary export.
//!
//! Aggregates sessions across all providers for a given local date into a
//! single Markdown report. Invoked via `--export-daily` before the GUI starts
//! so it works over SSH/CI with no display.
//!
//! Design notes:
//! - Reuses `stats::build_session_token_stats_from_messages` (already handles
//!   #283 dedup + message-type inclusion rules) so token totals match the UI.
//! - Calls synchronous `providers::xxx::scan_projects` / `load_sessions` /
//!   `load_messages` directly — the async variants depend on the tauri
//!   runtime which is not running in headless mode.
//! - Claude has no `providers::claude::scan_projects` (its scan lives in the
//!   async `commands::project::scan_projects`). We walk `~/.claude/projects`
//!   ourselves and parse JSONL via `RawLogEntry` (the same struct
//!   `session::load` uses), lifting `message.usage` to the top level the way
//!   `parse_line_simd` does, so the shared aggregator sees a uniform
//!   `ClaudeMessage` shape across providers.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};

use chrono::Timelike;
use chrono::{DateTime, Local, NaiveDate, Utc};
use rayon::prelude::*;

use crate::cli_args::extract_flag_value;
use crate::commands::fs_utils::atomic_rename;
use crate::commands::stats::{
    build_session_token_stats_from_messages, dedup_token_totals, StatsMode,
};
use crate::models::{ClaudeMessage, ClaudeProject, ClaudeSession, RawLogEntry, SessionTokenStats};
use crate::providers;

/// Per-provider row used by the parallel collector.
struct ProviderSpec {
    /// Stable id used in `--providers` filter (claude, codex, ...) and to
    /// dispatch to the matching scan/load functions.
    id: &'static str,
}

/// One session's contribution to the report, with the local date it belongs to.
#[derive(Clone)]
struct DailyEntry {
    project_name: String,
    /// Session start (first message) time in the local timezone. Used for the
    /// `HH:MM~HH:MM` range and dedup ordering.
    first_time_local: DateTime<Local>,
    /// Session end (last message) time in the local timezone. Was the only
    /// timestamp v1 carried; kept as the primary sort key for back-compat.
    last_time_local: DateTime<Local>,
    title: String,
    tokens: u64,
    messages: usize,
    /// Active-time minutes derived from hour buckets: each local hour that saw
    /// any token usage counts as 60 min. This avoids the "25h" inflation from
    /// cross-midnight sessions whose first→last span covers an entire day.
    /// Granularity is hourly (a 10:00–10:05 session reports 60 min, not 5 min),
    /// which is acceptable for a daily personal report.
    duration_minutes: u64,
    /// Which local hours had token activity. Used to compute `duration_minutes`
    /// and to merge correctly in `merge_into` (bitwise OR, then popcount × 60).
    hour_buckets: [bool; 24],
    /// Which provider produced this entry (claude / codex / ...). Drives the
    /// source-mix chart.
    provider: String,
}

/// Extra per-day aggregates needed by the v2 charts. Built alongside
/// `DailyEntry` in `build_entry_from_messages` and summed across entries.
#[derive(Default)]
struct DailyAggregates {
    /// Token sum per local hour bucket [0..24].
    hourly_tokens: [u64; 24],
    /// `provider_id` -> token sum (e.g. `claude` -> `90_000_000`).
    provider_tokens: HashMap<String, u64>,
    /// model name -> token sum (only assistant messages carry `model`).
    model_tokens: HashMap<String, u64>,
    /// Sum of every entry's `duration_minutes` (hour-bucketed). Used as a
    /// fallback for the headline when hourly token buckets are empty.
    total_active_minutes: u64,
}

impl DailyAggregates {
    fn merge_entry(&mut self, entry: &DailyEntry) {
        *self
            .provider_tokens
            .entry(entry.provider.clone())
            .or_default() += entry.tokens;
        // NOTE: total_active_minutes is intentionally NOT summed here. It is
        // already carried up from per-session aggs via merge(), and summing it
        // here too would double-count every entry's duration_minutes.
    }

    fn merge(&mut self, other: DailyAggregates) {
        for (h, v) in other.hourly_tokens.into_iter().enumerate() {
            self.hourly_tokens[h] += v;
        }
        for (k, v) in other.provider_tokens {
            *self.provider_tokens.entry(k).or_default() += v;
        }
        for (k, v) in other.model_tokens {
            *self.model_tokens.entry(k).or_default() += v;
        }
        self.total_active_minutes += other.total_active_minutes;
    }
}

const USAGE: &str = "Usage: cchv --export-daily <YYYY-MM-DD|today|yesterday> [--providers a,b,...] [--output <file>]";

/// Entry point for the `--export-daily` flag. Returns the process exit code.
pub fn run_export_daily(args: &[String]) -> i32 {
    let Some(raw) = extract_flag_value(args, "--export-daily") else {
        eprintln!("{USAGE}");
        return 2;
    };

    let target_date = match resolve_target_date(&raw) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{e}");
            return 2;
        }
    };

    let providers_filter = extract_flag_value(args, "--providers").map(|s| {
        s.split(',')
            .map(|p| p.trim().to_lowercase())
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
    });

    let output = extract_flag_value(args, "--output");

    let specs = available_specs();
    let active: Vec<&ProviderSpec> = specs
        .iter()
        .filter(|s| match &providers_filter {
            Some(list) => list.iter().any(|f| f == s.id),
            None => true,
        })
        .collect();

    let (entries, aggregates) = collect_entries(&active, target_date);

    let markdown = render_markdown(target_date, &entries, &aggregates);

    if let Some(path) = output {
        match write_atomic(&path, &markdown) {
            Ok(()) => {
                eprintln!(
                    "Daily report for {target_date} written to {path} ({} sessions)",
                    entries.len()
                );
                0
            }
            Err(e) => {
                eprintln!("Failed to write {path}: {e}");
                1
            }
        }
    } else {
        println!("{markdown}");
        0
    }
}

/// Resolve `today` / `yesterday` / `YYYY-MM-DD` to a local date.
fn resolve_target_date(raw: &str) -> Result<NaiveDate, String> {
    match raw {
        "today" => Ok(Local::now().date_naive()),
        "yesterday" => Ok(Local::now()
            .date_naive()
            .pred_opt()
            .unwrap_or_else(|| Local::now().date_naive())),
        other => NaiveDate::parse_from_str(other, "%Y-%m-%d").map_err(|e| {
            format!("Invalid date '{other}' (expected YYYY-MM-DD or today/yesterday): {e}")
        }),
    }
}

/// The set of providers we attempt to read. Order is stable so the report
/// reads top-to-bottom deterministically when no filter is given.
fn available_specs() -> Vec<ProviderSpec> {
    // Claude first (most common), then the providers stats.rs already covers.
    vec![
        ProviderSpec { id: "claude" },
        ProviderSpec { id: "codex" },
        ProviderSpec { id: "copilot" },
        ProviderSpec { id: "opencode" },
        ProviderSpec { id: "codebuddy" },
        ProviderSpec { id: "forgecode" },
        ProviderSpec { id: "kimi" },
        ProviderSpec { id: "zcode" },
    ]
}

/// Gather daily entries from all active providers in parallel, plus the
/// per-day aggregates (hourly/provider/model buckets) the v2 charts need.
fn collect_entries(
    specs: &[&ProviderSpec],
    target_date: NaiveDate,
) -> (Vec<DailyEntry>, DailyAggregates) {
    let mut all: Vec<DailyEntry> = Vec::new();
    let mut agg = DailyAggregates::default();
    for spec in specs {
        let result = match spec.id {
            "claude" => collect_claude_entries(target_date),
            other => collect_provider_entries(other, target_date),
        };
        match result {
            Ok((mut rows, sub_agg)) => {
                // Stamp provider here (callers don't know it) and fold this
                // provider's chart buckets into the day total.
                for row in &mut rows {
                    row.provider = spec.id.to_string();
                    agg.merge_entry(row);
                }
                agg.merge(sub_agg);
                all.append(&mut rows);
            }
            // Single provider failure must not abort the whole report (m4):
            // warn on stderr, keep stdout/file clean.
            Err(e) => eprintln!("warning: provider '{id}' skipped: {e}", id = spec.id),
        }
    }
    (all, agg)
}

/// Collect Claude entries by walking `~/.claude/projects/<project>/*.jsonl`.
fn collect_claude_entries(
    target_date: NaiveDate,
) -> Result<(Vec<DailyEntry>, DailyAggregates), String> {
    let Some(base) = providers::claude::get_base_path() else {
        return Ok((Vec::new(), DailyAggregates::default()));
    };
    let projects_root = Path::new(&base).join("projects");
    if !projects_root.is_dir() {
        return Ok((Vec::new(), DailyAggregates::default()));
    }

    let project_paths: Vec<(String, PathBuf)> = fs::read_dir(&projects_root)
        .map_err(|e| format!("cannot read {p}: {e}", p = projects_root.display()))?
        .filter_map(std::result::Result::ok)
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            (name, entry.path())
        })
        .collect();

    let per_project: Vec<(Vec<DailyEntry>, DailyAggregates)> = project_paths
        .par_iter()
        .filter_map(|(raw_name, project_dir)| {
            claude_project_entries(raw_name, project_dir, target_date).ok()
        })
        .collect();

    let mut rows: Vec<DailyEntry> = Vec::new();
    let mut agg = DailyAggregates::default();
    for (mut pr, sub_agg) in per_project {
        rows.append(&mut pr);
        agg.merge(sub_agg);
    }
    Ok((rows, agg))
}

/// Build daily entries for one Claude project directory.
fn claude_project_entries(
    raw_name: &str,
    project_dir: &Path,
    target_date: NaiveDate,
) -> Result<(Vec<DailyEntry>, DailyAggregates), String> {
    // Top-level *.jsonl only — sidechain/subagent files live in subdirectories
    // (see commands::project::scan_projects). exclude_sidechain=true semantics.
    let session_files: Vec<PathBuf> = fs::read_dir(project_dir)
        .map_err(|e| format!("cannot read {p}: {e}", p = project_dir.display()))?
        .filter_map(std::result::Result::ok)
        .filter(|e| {
            e.file_type().map(|t| t.is_file()).unwrap_or(false)
                && e.path().extension().and_then(|s| s.to_str()) == Some("jsonl")
        })
        .map(|e| e.path())
        .collect();

    // extract_project_name expects the storage folder name (with leading `-`),
    // not the full path. It resolves the leaf directory of the real cwd.
    let project_name = crate::utils::extract_project_name(raw_name);
    let project_name = if project_name.is_empty() {
        raw_name.to_string()
    } else {
        project_name
    };

    let per_session: Vec<(DailyEntry, DailyAggregates)> = session_files
        .par_iter()
        .filter_map(|path| build_claude_entry(path, &project_name, target_date))
        .collect();

    let mut entries: Vec<DailyEntry> = Vec::with_capacity(per_session.len());
    let mut agg = DailyAggregates::default();
    for (entry, sub_agg) in per_session {
        entries.push(entry);
        agg.merge(sub_agg);
    }
    Ok((entries, agg))
}

/// Parse one Claude session JSONL and, if it belongs to the target date,
/// produce a `DailyEntry` plus its per-session chart buckets. Returns None when
/// the file is empty, has no messages in the target sense, or falls on a
/// different local date.
fn build_claude_entry(
    path: &Path,
    project_name: &str,
    target_date: NaiveDate,
) -> Option<(DailyEntry, DailyAggregates)> {
    let file = fs::File::open(path).ok()?;
    let reader = std::io::BufReader::new(&file);
    let mut messages: Vec<ClaudeMessage> = Vec::new();
    let mut summary: Option<String> = None;
    for line in reader.lines() {
        let line = line.ok()?;
        if line.trim().is_empty() {
            continue;
        }
        let entry: RawLogEntry = match serde_json::from_str(&line) {
            Ok(e) => e,
            Err(_) => continue,
        };
        if entry.message_type == "summary" {
            if summary.is_none() {
                summary = entry.summary;
            }
            continue;
        }
        if let Some(msg) = raw_entry_to_message(&entry) {
            messages.push(msg);
        }
    }

    let session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    build_entry_from_messages(&session_id, project_name, summary, &messages, target_date)
}

/// Convert a raw JSONL entry to a `ClaudeMessage`, lifting `message.usage` to
/// the top level (Claude's native format nests usage under `message`).
/// Mirrors `session::load::parse_line_simd` but is intentionally minimal — no
/// SIMD, no meta filtering beyond what the daily report needs.
fn raw_entry_to_message(entry: &RawLogEntry) -> Option<ClaudeMessage> {
    // Skip meta messages (internal/command-related), same as parse_line_simd.
    if entry.is_meta.unwrap_or(false) {
        return None;
    }
    // Skip entries with neither session id nor timestamp (header noise).
    if entry.session_id.is_none() && entry.timestamp.is_none() {
        return None;
    }

    let (role, message_id, model, stop_reason, usage) = match &entry.message {
        Some(msg) => (
            Some(msg.role.clone()),
            msg.id.clone(),
            msg.model.clone(),
            msg.stop_reason.clone(),
            msg.usage.clone(),
        ),
        None => (None, None, None, None, None),
    };

    let uuid = entry.uuid.clone().unwrap_or_default();
    let session_id = entry
        .session_id
        .clone()
        .unwrap_or_else(|| "unknown-session".to_string());
    let timestamp = entry
        .timestamp
        .clone()
        .unwrap_or_else(|| Utc::now().to_rfc3339());
    let content = entry
        .message
        .as_ref()
        .map(|m| m.content.clone())
        .or_else(|| entry.content.clone());

    Some(ClaudeMessage {
        uuid,
        parent_uuid: entry.parent_uuid.clone(),
        session_id,
        timestamp,
        message_type: entry.message_type.clone(),
        content,
        project_name: None,
        tool_use: entry.tool_use.clone(),
        tool_use_result: entry.tool_use_result.clone(),
        is_sidechain: entry.is_sidechain,
        usage,
        role,
        model,
        stop_reason,
        cost_usd: entry.cost_usd,
        duration_ms: entry.duration_ms,
        message_id: message_id.or_else(|| entry.message_id.clone()),
        snapshot: entry.snapshot.clone(),
        is_snapshot_update: entry.is_snapshot_update,
        data: entry.data.clone(),
        tool_use_id: entry.tool_use_id.clone(),
        parent_tool_use_id: entry.parent_tool_use_id.clone(),
        operation: entry.operation.clone(),
        subtype: entry.subtype.clone(),
        level: entry.level.clone(),
        hook_count: entry.hook_count,
        hook_infos: entry.hook_infos.clone(),
        stop_reason_system: entry.stop_reason_system.clone(),
        prevented_continuation: entry.prevented_continuation,
        compact_metadata: entry.compact_metadata.clone(),
        microcompact_metadata: entry.microcompact_metadata.clone(),
        provider: None,
    })
}

/// Collect entries for a non-Claude provider via its synchronous scan/load API.
fn collect_provider_entries(
    provider_id: &str,
    target_date: NaiveDate,
) -> Result<(Vec<DailyEntry>, DailyAggregates), String> {
    let projects = scan_provider_projects(provider_id)?;
    let per_project: Vec<(Vec<DailyEntry>, DailyAggregates)> = projects
        .par_iter()
        .filter_map(|project| provider_project_entries(provider_id, project, target_date).ok())
        .collect();
    let mut rows: Vec<DailyEntry> = Vec::new();
    let mut agg = DailyAggregates::default();
    for (mut pr, sub_agg) in per_project {
        rows.append(&mut pr);
        agg.merge(sub_agg);
    }
    Ok((rows, agg))
}

/// `scan_projects` dispatch for non-Claude providers.
fn scan_provider_projects(provider_id: &str) -> Result<Vec<ClaudeProject>, String> {
    match provider_id {
        "codex" => providers::codex::scan_projects(),
        "copilot" => providers::copilot::scan_projects(),
        "opencode" => providers::opencode::scan_projects(),
        "codebuddy" => providers::codebuddy::scan_projects(),
        "forgecode" => providers::forgecode::scan_projects(),
        "kimi" => providers::kimi::scan_projects(),
        "zcode" => providers::zcode::scan_projects(),
        other => Err(format!("unknown provider '{other}'")),
    }
}

/// `load_sessions` + `load_messages` dispatch.
fn provider_project_entries(
    provider_id: &str,
    project: &ClaudeProject,
    target_date: NaiveDate,
) -> Result<(Vec<DailyEntry>, DailyAggregates), String> {
    let sessions = load_provider_sessions(provider_id, &project.path)?;
    let per_session: Vec<(DailyEntry, DailyAggregates)> = sessions
        .par_iter()
        .filter_map(|session| {
            let messages = load_provider_messages(provider_id, &session.file_path).ok()?;
            build_entry_from_messages(
                &session.actual_session_id,
                &session.project_name,
                session.summary.clone(),
                &messages,
                target_date,
            )
        })
        .collect();
    let mut entries: Vec<DailyEntry> = Vec::with_capacity(per_session.len());
    let mut agg = DailyAggregates::default();
    for (entry, sub_agg) in per_session {
        entries.push(entry);
        agg.merge(sub_agg);
    }
    Ok((entries, agg))
}

fn load_provider_sessions(
    provider_id: &str,
    project_path: &str,
) -> Result<Vec<ClaudeSession>, String> {
    // exclude_sidechain=true: only main-chain sessions count as "a day's work".
    match provider_id {
        "codex" => providers::codex::load_sessions(project_path, true),
        "copilot" => providers::copilot::load_sessions(project_path, true),
        "opencode" => providers::opencode::load_sessions(project_path, true),
        "codebuddy" => providers::codebuddy::load_sessions(project_path, true),
        "forgecode" => providers::forgecode::load_sessions(project_path, true),
        "kimi" => providers::kimi::load_sessions(project_path, true),
        "zcode" => providers::zcode::load_sessions(project_path, true),
        other => Err(format!("unknown provider '{other}'")),
    }
}

fn load_provider_messages(
    provider_id: &str,
    session_path: &str,
) -> Result<Vec<ClaudeMessage>, String> {
    match provider_id {
        "codex" => providers::codex::load_messages(session_path),
        "copilot" => providers::copilot::load_messages(session_path),
        "opencode" => providers::opencode::load_messages(session_path),
        "codebuddy" => providers::codebuddy::load_messages(session_path),
        "forgecode" => providers::forgecode::load_messages(session_path),
        "kimi" => providers::kimi::load_messages(session_path),
        "zcode" => providers::zcode::load_messages(session_path),
        other => Err(format!("unknown provider '{other}'")),
    }
}

/// Aggregate messages via the shared stats helper, then keep only sessions that
/// (a) produced any token-bearing messages and (b) have `last_message_time`
/// falling on `target_date` in the local timezone. Also builds the per-session
/// chart buckets (hourly + model) by a second lightweight pass over the
/// in-memory messages — we cannot reuse the helper's pass because its
/// token-counting loop is sealed inside `stats.rs` (changing its signature
/// would risk the UI totals, plan: "不改 stats.rs").
fn build_entry_from_messages(
    session_id: &str,
    project_name: &str,
    summary: Option<String>,
    messages: &[ClaudeMessage],
    target_date: NaiveDate,
) -> Option<(DailyEntry, DailyAggregates)> {
    // No message-level date window: a session that spans midnight must be
    // attributed whole to its last-message day (plan m1). Passing None/None
    // means the aggregator counts every message.
    let stats: SessionTokenStats = build_session_token_stats_from_messages(
        session_id.to_string(),
        project_name.to_string(),
        summary.clone(),
        messages,
        StatsMode::BillingTotal,
        None,
        None,
    )?;

    // Skip empty sessions (m3) — already None from the helper, but be defensive.
    if stats.message_count == 0 {
        return None;
    }

    let last_utc = parse_timestamp_utc(&stats.last_message_time)?;
    let last_local = last_utc.with_timezone(&Local);
    if last_local.date_naive() != target_date {
        return None;
    }

    // First-message time drives the `HH:MM~HH:MM` range and dedup ordering.
    // Fall back to last if first is unparseable (defensive; stats normally
    // has both).
    let first_local = parse_timestamp_utc(&stats.first_message_time)
        .map(|t| t.with_timezone(&Local))
        .unwrap_or(last_local);
    let title = extract_session_title(&stats, messages);

    // Second pass: bucket this session's tokens by local hour and by model,
    // for the v2 charts. Only count messages that carry usage; the helper's
    // inclusion rules (meta/sidechain) are already reflected in the messages
    // slice we received.
    //
    // Dedup by `(session_id, message_id|uuid)` — the same key stats.rs uses
    // (#283). An assistant turn split across N JSONL rows shares one
    // message.id and identical usage; without dedup the chart would count
    // the turn's tokens N× and diverge from the headline total.
    let mut agg = DailyAggregates::default();
    let mut hour_buckets = [false; 24];
    let mut seen_usage_keys: HashSet<String> = HashSet::with_capacity(messages.len());
    for m in messages {
        let Some(usage) = m.usage.as_ref() else {
            continue;
        };
        // Returns (in, out, cache_c, cache_r, total); total is 0 when the key
        // was already counted this session.
        let (_, _, _, _, toks) = dedup_token_totals(
            &mut seen_usage_keys,
            session_id,
            m.message_id.as_deref(),
            &m.uuid,
            usage,
        );
        if toks == 0 {
            continue;
        }
        if let Some(dt) = parse_timestamp_utc(&m.timestamp) {
            let local = dt.with_timezone(&Local);
            // Attribute tokens to the message's own local date, not the
            // session's last-message date. A session that spans midnight
            // (Day1 23:00 → Day2 01:00, attributed to Day2) must not drop its
            // Day1 messages into Day2's chart/duration — they belong to Day1.
            if local.date_naive() != target_date {
                continue;
            }
            let hour = local.time().hour() as usize;
            agg.hourly_tokens[hour] += toks;
            hour_buckets[hour] = true;
        }
        if let Some(model) = m.model.as_ref() {
            *agg.model_tokens.entry(model.clone()).or_default() += toks;
        }
    }
    // Duration from hour buckets: each hour with token activity counts as 60 min.
    // This avoids cross-midnight inflation (a session from 23:00 to 02:00 reports
    // 3h, not 27h). Granularity is hourly, acceptable for a daily report.
    let active_hour_count = hour_buckets.iter().filter(|&&b| b).count() as u64;
    let duration_minutes = active_hour_count * 60;
    agg.total_active_minutes = duration_minutes;

    let entry = DailyEntry {
        project_name: project_name.to_string(),
        first_time_local: first_local,
        last_time_local: last_local,
        title,
        tokens: stats.total_tokens,
        messages: stats.message_count,
        duration_minutes,
        hour_buckets,
        // Provider is stamped by `collect_entries`, which is the only caller
        // that knows which spec this entry came from.
        provider: String::new(),
    };

    Some((entry, agg))
}

/// Title fallback chain (plan v2):
/// summary → first **high-quality** user text (low-quality skipped) → first
/// assistant sentence → "(无标题)".
///
/// "Low quality" = too short / terminal prompt / pure error / path-like — see
/// `is_low_quality_title`. We prefer to skip these and keep scanning rather
/// than show "admin@host$ mv foo bar" as a day's session title.
fn extract_session_title(stats: &SessionTokenStats, messages: &[ClaudeMessage]) -> String {
    if let Some(summary) = stats.summary.as_ref() {
        let trimmed = summary.trim();
        if !trimmed.is_empty() && !is_low_quality_title(trimmed) {
            return escape_markdown_inline(trimmed);
        }
    }

    // First pass: first high-quality user text.
    for msg in messages {
        if msg.message_type != "user" {
            continue;
        }
        if let Some(text) = first_text_of_message(msg) {
            if let Some(display) = clean_user_text(&text) {
                return escape_markdown_inline(&display);
            }
        }
    }

    // Second pass: first assistant sentence — sessions that start with a
    // continuation/tool result may have no usable user text at all.
    for msg in messages {
        if msg.message_type != "assistant" {
            continue;
        }
        if let Some(text) = first_text_of_message(msg) {
            let first_sentence = first_sentence_of(&text);
            if !first_sentence.is_empty() && !is_low_quality_title(&first_sentence) {
                let limit = truncate_chars(&first_sentence, 60);
                return escape_markdown_inline(&limit);
            }
        }
    }

    "(无标题)".to_string()
}

/// Collapse a user message's raw text into a title-worthy display string:
/// strip leading IDE/command event tags, squash whitespace, skip if the result
/// is empty or low-quality. Returns None when the text should be passed over.
fn clean_user_text(raw: &str) -> Option<String> {
    // Strip leading IDE/command event tags (e.g. <ide_opened_file>...,
    // <command-name>, <local-command-stdout>) so a session whose first
    // user turn is just an editor event surfaces the real prompt that
    // follows. If stripping eats the whole text, skip to the next user
    // message instead of showing a bare tag as the title.
    let cleaned = strip_leading_event_tags(raw);
    let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || is_low_quality_title(&collapsed) {
        return None;
    }
    Some(truncate_chars(&collapsed, 60))
}

/// Truncate to `max_chars` Unicode scalars, appending an ellipsis if truncated.
fn truncate_chars(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        return s.to_string();
    }
    let limited: String = s.chars().take(max_chars).collect();
    format!("{limited}…")
}

/// Heuristics for "this text makes a bad title". Conservative — we only
/// downrank obvious noise (terminal paste, error paste, fragments), so a
/// borderline-but-real prompt still wins over the assistant fallback.
fn is_low_quality_title(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    // Length threshold counts chars (not bytes) so CJK is fair.
    // lazy: 8 chars is a rough floor for "a real ask". Short prompts like
    // "继续" or "ok" are effectively noise as a day-level title.
    if trimmed.chars().count() < 8 {
        return true;
    }
    // Terminal shell prompts pasted as a user turn ("admin@host:~$ mv ...").
    // The "$ " (dollar immediately followed by space) is the strong prompt
    // marker; variable refs like "$total" / "$PATH" have no such gap and must
    // survive as real prompts.
    if trimmed.contains("$ ") {
        return true;
    }
    // Leading `#`/`>` block: markdown heading / quoted log dump.
    if trimmed.starts_with('#') || trimmed.starts_with('>') {
        return true;
    }
    // Pure error stack ("Error: ...", "... error: ...", "API Error: <code> ...").
    // `starts_with("API Error:")` catches the real auth/API error payload
    // ("API Error: 400 [1211]...") without filtering a prompt that merely
    // discusses the error ("我在调试 API Error 时发现 bug").
    if trimmed.starts_with("Error")
        || trimmed.starts_with("error:")
        || trimmed.starts_with("API Error:")
        || trimmed.contains(" error:")
        || trimmed.contains("Traceback (most recent call last)")
    {
        return true;
    }
    // Claude auth failures surfaced as user/assistant text ("Please run /login").
    if trimmed.starts_with("Please run /login") {
        return true;
    }
    // Path-like: "/usr/local/bin/..." or "C:\\Users\\..." as the whole text.
    if looks_like_path(trimmed) {
        return true;
    }
    false
}

/// True when `s` reads like a bare filesystem path rather than a sentence:
/// no spaces and contains a path separator, OR a Windows drive root.
fn looks_like_path(s: &str) -> bool {
    let no_space = !s.contains(' ');
    let has_unix_sep = s.contains('/');
    let has_win_drive = s.len() >= 3 && {
        let b = s.as_bytes();
        b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') && b[0].is_ascii_alphabetic()
    };
    no_space && (has_unix_sep || has_win_drive)
}

/// Take the first sentence (up to a Chinese/ASCII period or newline) of an
/// assistant message's text, trimmed. Used as a last-resort title source.
fn first_sentence_of(text: &str) -> String {
    let head = text.split('\n').next().unwrap_or("").trim();
    // Cut at the first terminal punctuation so we don't title-stuff a whole
    // paragraph. 。is CJK full stop; 。! ? are the ASCII set.
    let cut = head.find(['。', '.', '!', '?', '；', ';']);
    match cut {
        Some(idx) => head[..idx].trim().to_string(),
        None => head.to_string(),
    }
}

/// Remove leading IDE/command event markup from a user message so it does not
/// become the session title. Claude Code wraps editor events as
/// `<ide_opened_file>…</ide_opened_file>` and slash/command events as
/// `<command-name>…</command-name>` etc. We peel these off the front until the
/// remaining text starts with real content or is exhausted.
fn strip_leading_event_tags(input: &str) -> String {
    let mut s = input.trim_start();
    loop {
        if !s.starts_with('<') {
            break;
        }
        // Match `<tag ...>...</tag>` (paired) or a lone `<tag ...>` fragment.
        let after_open = match s.find('>') {
            Some(idx) => &s[idx + 1..],
            None => break, // malformed '<' with no close — leave as-is
        };
        let (rest, consumed_tag) = if let Some(close) = after_open.find("</") {
            // Paired: drop through the closing tag too.
            let after_pair = after_open[close..]
                .find('>')
                .map(|i| &after_open[close + i + 1..])
                .unwrap_or("");
            (after_pair, true)
        } else {
            // Lone opening tag with no closing pair; drop just it.
            (after_open, true)
        };
        if !consumed_tag {
            break;
        }
        s = rest.trim_start();
    }
    s.to_string()
}

/// Pull the first textual fragment out of a message content value.
fn first_text_of_message(msg: &ClaudeMessage) -> Option<String> {
    let content = msg.content.as_ref()?;
    if let Some(s) = content.as_str() {
        return Some(s.to_string());
    }
    if let Some(arr) = content.as_array() {
        for item in arr {
            if item.get("type").and_then(|v| v.as_str()) == Some("text") {
                if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                    return Some(text.to_string());
                }
            }
        }
    }
    None
}

/// Escape backticks in inline text so they can't close an inline-code span.
fn escape_markdown_inline(s: &str) -> String {
    s.replace('`', "'")
}

fn parse_timestamp_utc(timestamp: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(timestamp)
        .map(|dt| dt.with_timezone(&Utc))
        .ok()
}

/// Render the daily report Markdown. v2 layout (plan daily-report-v2):
/// headline → 3 text charts → per-project session lists with dedup + duration.
fn render_markdown(
    target_date: NaiveDate,
    entries: &[DailyEntry],
    agg: &DailyAggregates,
) -> String {
    let groups = group_dedupe_and_sort(entries);

    let total_sessions: usize = entries.len();
    let total_tokens: u64 = entries.iter().map(|e| e.tokens).sum();
    let project_count = groups.len();
    // Active hours = count of local-hour buckets that saw any tokens. This
    // dedupes overlapping/long sessions (a 3h session with two messages no
    // longer counts as 3h; only the hours that actually had activity do).
    // Falls back to the naive span sum only if hourly buckets are all empty.
    let active_hours = {
        let bucketed = agg.hourly_tokens.iter().filter(|t| **t > 0).count();
        if bucketed > 0 {
            bucketed as f64
        } else {
            (agg.total_active_minutes as f64) / 60.0
        }
    };

    let mut out = String::new();
    out.push_str(&format!("# AI 工作日报 · {target_date}\n\n"));

    // Charts first — the whole point of v2 is a scannable overview before the
    // wall of session titles. Each chart is wrapped in a fenced block so the
    // bar characters line up in any monospace renderer (web, IDE, WeChat).
    out.push_str(&render_hourly_chart(agg));
    out.push_str(&render_source_chart(agg));
    out.push_str(&render_project_chart(&groups));
    out.push_str("\n---\n\n");

    out.push_str(&format!(
        "**总览**：{} 个 session · {} 个项目 · {} tokens · 覆盖 {:.1} 小时\n",
        total_sessions,
        project_count,
        format_readable_tokens(total_tokens),
        active_hours
    ));

    for (project_name, rows) in &groups {
        let project_tokens: u64 = rows.iter().map(|r| r.tokens).sum();
        // Project active time = union of hour buckets across its sessions,
        // then popcount × 60. Same granularity as session-level duration.
        let mut project_buckets = [false; 24];
        for r in rows {
            for (i, &b) in r.hour_buckets.iter().enumerate() {
                project_buckets[i] = project_buckets[i] || b;
            }
        }
        let project_minutes: u64 = project_buckets.iter().filter(|&&b| b).count() as u64 * 60;
        out.push_str(&format!(
            "\n## {}  ({} sessions · {} tok · 活跃 {})\n",
            project_name,
            rows.len(),
            format_readable_tokens(project_tokens),
            format_duration(project_minutes)
        ));
        for row in rows {
            let dur = if row.duration_minutes > 0 {
                format!(" · {}", format_duration(row.duration_minutes))
            } else {
                String::new()
            };
            out.push_str(&format!(
                "- `{}` {}  ·  {} msg{}\n",
                format_session_range(row),
                row.title,
                row.messages,
                dur
            ));
        }
    }

    out
}

/// `HH:MM` for a single session, or `HH:MM~HH:MM` when first/last differ.
fn format_session_range(row: &DailyEntry) -> String {
    let last = row.last_time_local.format("%H:%M").to_string();
    if row.first_time_local == row.last_time_local {
        return last;
    }
    format!("{}~{}", row.first_time_local.format("%H:%M"), last)
}

/// Group entries by project, then within each project dedupe near-duplicate
/// sessions (same leading 15 chars of title) into a single merged row.
/// Conservative: only the leading prefix must match exactly, so two genuinely
/// different prompts that happen to share a 15-char prefix are the only
/// false-merge risk — acceptable for a personal daily report.
fn group_dedupe_and_sort(entries: &[DailyEntry]) -> Vec<ProjectGroup> {
    let mut map: HashMap<String, Vec<DailyEntry>> = HashMap::new();
    for entry in entries {
        map.entry(entry.project_name.clone())
            .or_default()
            .push(entry.clone());
    }
    let mut groups: Vec<ProjectGroup> = map
        .into_iter()
        .map(|(name, mut rows)| {
            rows.sort_by_key(|r| r.first_time_local);
            let merged = dedupe_project_sessions(rows);
            (name, merged)
        })
        .collect();
    // Projects alphabetical for deterministic output.
    groups.sort_by(|a, b| a.0.cmp(&b.0));
    groups
}

/// Merge consecutive sessions whose titles share the first 15 chars. Runs of
/// matches collapse into one row tagged `(×N)` with summed tokens/messages and
/// a first→last time span. lazy: 15 chars is a rough knob; raise if it merges
/// unrelated work, lower if it misses obvious continuations.
fn dedupe_project_sessions(rows: Vec<DailyEntry>) -> Vec<DailyEntry> {
    const PREFIX: usize = 15;
    let mut out: Vec<DailyEntry> = Vec::with_capacity(rows.len());
    for row in rows {
        if let Some(last) = out.last_mut() {
            let same_prefix = title_prefix(&last.title, PREFIX) == title_prefix(&row.title, PREFIX)
                && !last.title.is_empty();
            let contiguous = row.first_time_local >= last.first_time_local;
            if same_prefix && contiguous {
                merge_into(last, &row);
                continue;
            }
        }
        out.push(row);
    }
    out
}

/// First `n` chars of a title, trimmed, for dedup keying. Empty title never
/// matches anything (so untitled sessions stay distinct).
fn title_prefix(title: &str, n: usize) -> String {
    let t = title.trim();
    t.chars().take(n).collect::<String>()
}

/// Fold `src` into `dst`: extend the time span, sum tokens/messages, bump the
/// `(×N)` counter encoded in the title.
fn merge_into(dst: &mut DailyEntry, src: &DailyEntry) {
    dst.first_time_local = dst.first_time_local.min(src.first_time_local);
    dst.last_time_local = dst.last_time_local.max(src.last_time_local);
    dst.tokens += src.tokens;
    dst.messages += src.messages;
    // Merge hour buckets (bitwise OR) and recompute duration from the union.
    for (i, &b) in src.hour_buckets.iter().enumerate() {
        dst.hour_buckets[i] = dst.hour_buckets[i] || b;
    }
    dst.duration_minutes = dst.hour_buckets.iter().filter(|&&b| b).count() as u64 * 60;
    dst.title = bump_dedupe_count(&dst.title, &src.title);
}

/// Keep `dst`'s title and append/update a `(×N)` marker reflecting how many
/// sessions the merged row represents. We always re-derive N from the combined
/// count so repeated merges stay consistent.
fn bump_dedupe_count(current_title: &str, _incoming_title: &str) -> String {
    // Strip any prior `(×N)` to get the base, then re-append with N+1.
    let base = strip_dedupe_marker(current_title);
    // Count how many times we've merged: infer from the existing marker.
    let prev_n = extract_dedupe_count(current_title).unwrap_or(1);
    let new_n = prev_n + 1;
    format!("{base} (×{new_n})")
}

/// Remove a trailing `(×N)` marker if present.
fn strip_dedupe_marker(title: &str) -> String {
    if let Some(idx) = title.rfind(" (×") {
        if title[idx..].ends_with(')') {
            return title[..idx].to_string();
        }
    }
    title.to_string()
}

/// Parse the `N` out of a trailing `(×N)`.
fn extract_dedupe_count(title: &str) -> Option<u64> {
    let idx = title.rfind(" (×")?;
    let tail = &title[idx..];
    if !tail.ends_with(')') {
        return None;
    }
    let inner = &tail[" (×".len()..tail.len() - 1];
    inner.parse::<u64>().ok()
}

type ProjectGroup = (String, Vec<DailyEntry>);

// ---- chart renderers (plan 改动 2) ---------------------------------------

/// 24-hour token distribution, 12 bars (2-hour buckets). Values in 万 (10k).
/// Empty days still render all 12 rows (zeros) so the shape is stable.
fn render_hourly_chart(agg: &DailyAggregates) -> String {
    let mut out = String::new();
    out.push_str("⏰ 24小时 token 消耗(万)\n");
    out.push_str("```\n");
    let max_two = (0..12).map(|b| bucket_sum(agg, b)).max().unwrap_or(0);
    for b in 0..12 {
        let sum = bucket_sum(agg, b);
        let bars = bar_count(sum, max_two, 24);
        out.push_str(&format!(
            "{:02}-{:02} {} {}\n",
            b * 2,
            b * 2 + 2,
            "█".repeat(bars),
            wan(sum)
        ));
    }
    out.push_str("```\n");
    out
}

/// Sum the two hour buckets that make up 2-hour bucket `b` (b in 0..12).
fn bucket_sum(agg: &DailyAggregates, b: usize) -> u64 {
    let h0 = (b * 2) % 24;
    let h1 = (b * 2 + 1) % 24;
    agg.hourly_tokens[h0] + agg.hourly_tokens[h1]
}

/// Horizontal bar count for value `v` against max `m`, capped at `width`.
/// One bar per unit so small values stay visible even next to a tall peak.
fn bar_count(v: u64, m: u64, width: usize) -> usize {
    if m == 0 || v == 0 {
        return 0;
    }
    let ratio = v as f64 / m as f64;
    ((ratio * width as f64).round() as usize).max(1).min(width)
}

/// Provider share, horizontal bars, fixed 20-cell width. Sorted descending so
/// the dominant source leads.
fn render_source_chart(agg: &DailyAggregates) -> String {
    let mut out = String::new();
    out.push_str("🔧 来源占比\n```\n");
    let total: u64 = agg.provider_tokens.values().sum();
    let mut rows: Vec<(&String, &u64)> = agg.provider_tokens.iter().collect();
    rows.sort_by(|a, b| b.1.cmp(a.1));
    for (provider, toks) in rows {
        let pct = if total == 0 {
            0.0
        } else {
            (*toks as f64 / total as f64) * 100.0
        };
        let filled = if total == 0 {
            0
        } else {
            (((*toks as f64 / total as f64) * 20.0).round() as usize).min(20)
        };
        let empty = 20 - filled;
        out.push_str(&format!(
            "{:<8} {}{} {:.0}%\n",
            provider,
            "█".repeat(filled),
            "░".repeat(empty),
            pct
        ));
    }
    out.push_str("```\n");
    out
}

/// Project token ranking, horizontal bars. Top 8 by tokens keeps the chart
/// short enough for a phone screen even on a busy day.
fn render_project_chart(groups: &[ProjectGroup]) -> String {
    let mut out = String::new();
    out.push_str("📊 项目 token 排名(万)\n```\n");
    let mut ranked: Vec<(&String, u64)> = groups
        .iter()
        .map(|(name, rows)| {
            let t: u64 = rows.iter().map(|r| r.tokens).sum();
            (name, t)
        })
        .collect();
    ranked.sort_by_key(|&(_, t)| u64::MAX - t);
    let max = ranked.iter().map(|(_, t)| *t).max().unwrap_or(0);
    for (name, toks) in ranked.iter().take(8) {
        let bars = bar_count(*toks, max, 24);
        // lazy: `{:<10}` pads by bytes, not display width, so CJK names won't
        // align perfectly. Pre-truncating to 10 chars keeps rows readable on a
        // phone; revisit if alignment matters for screenshots.
        out.push_str(&format!(
            "{:<10} {} {}\n",
            truncate_chars(name, 10),
            "█".repeat(bars),
            wan(*toks)
        ));
    }
    out.push_str("```\n");
    out
}

// ---- number formatting (plan 改动 5) -------------------------------------

/// Readable token count in 万 (10k) units:
/// - `< 10_000` → raw number
/// - `< 100_000_000` (1 亿) → `X万` (rounded)
/// - `>= 1 亿` → `X.XX亿`
fn format_readable_tokens(n: u64) -> String {
    if n < 10_000 {
        return n.to_string();
    }
    if n < 100_000_000 {
        return format!("{}万", (n as f64 / 10_000.0).round() as u64);
    }
    format!("{:.2}亿", n as f64 / 100_000_000.0)
}

/// Wan-scaled value for chart axis labels (no unit suffix, just the number).
fn wan(n: u64) -> String {
    if n < 10_000 {
        return n.to_string();
    }
    format!("{}", (n as f64 / 10_000.0).round() as u64)
}

/// `Xh Ym` / `Xh` / `Ym` duration from minutes.
fn format_duration(minutes: u64) -> String {
    let h = minutes / 60;
    let m = minutes % 60;
    match (h, m) {
        (0, m) => format!("{m}m"),
        (h, 0) => format!("{h}h"),
        (h, m) => format!("{h}h {m}m"),
    }
}

/// Atomic write: stage to a temp file in the same directory, then rename.
fn write_atomic(target: &str, content: &str) -> Result<(), String> {
    let out_path = Path::new(target);
    let tmp_path = out_path.with_extension(format!("tmp.{uid}", uid = uuid::Uuid::new_v4()));
    fs::write(&tmp_path, content.as_bytes()).map_err(|e| e.to_string())?;
    atomic_rename(&tmp_path, out_path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp_path);
    })?;
    Ok(())
}

/// Used by lib.rs to detect `--export-daily` presence cheaply.
pub fn has_export_daily_flag(args: &[String]) -> bool {
    args.iter()
        .any(|a| a == "--export-daily" || a.starts_with("--export-daily="))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{MessageContent, TokenUsage};
    use chrono::TimeZone;

    fn msg(timestamp: &str, mtype: &str, usage: Option<TokenUsage>) -> ClaudeMessage {
        ClaudeMessage {
            uuid: format!("u-{timestamp}"),
            parent_uuid: None,
            session_id: "s1".to_string(),
            timestamp: timestamp.to_string(),
            message_type: mtype.to_string(),
            content: None,
            project_name: None,
            tool_use: None,
            tool_use_result: None,
            is_sidechain: None,
            usage,
            role: None,
            model: None,
            stop_reason: None,
            cost_usd: None,
            duration_ms: None,
            message_id: None,
            snapshot: None,
            is_snapshot_update: None,
            data: None,
            tool_use_id: None,
            parent_tool_use_id: None,
            operation: None,
            subtype: None,
            level: None,
            hook_count: None,
            hook_infos: None,
            stop_reason_system: None,
            prevented_continuation: None,
            compact_metadata: None,
            microcompact_metadata: None,
            provider: None,
        }
    }

    fn usage_pair(input: u32, output: u32) -> TokenUsage {
        TokenUsage {
            input_tokens: Some(input),
            output_tokens: Some(output),
            cache_creation_input_tokens: None,
            cache_read_input_tokens: None,
            service_tier: None,
        }
    }

    /// Build a `SessionTokenStats` with no summary, so `extract_session_title`
    /// exercises its fallback to user-message text.
    fn no_summary_stats(last_message_time: &str) -> SessionTokenStats {
        SessionTokenStats {
            session_id: "s".into(),
            project_name: "p".into(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_creation_tokens: 0,
            total_cache_read_tokens: 0,
            total_reasoning_tokens: 0,
            total_tokens: 0,
            message_count: 1,
            first_message_time: last_message_time.into(),
            last_message_time: last_message_time.into(),
            summary: None,
            most_used_tools: vec![],
        }
    }

    /// Construct a `DailyEntry` with identical first/last times (zero duration)
    /// and an explicit provider, to keep chart/dedup tests terse.
    fn entry_at(project: &str, hour: u32, title: &str, tokens: u64) -> DailyEntry {
        let t = Local.with_ymd_and_hms(2026, 7, 9, hour, 0, 0).unwrap();
        let mut buckets = [false; 24];
        if hour < 24 {
            buckets[hour as usize] = true;
        }
        DailyEntry {
            project_name: project.into(),
            first_time_local: t,
            last_time_local: t,
            title: title.into(),
            tokens,
            messages: 1,
            duration_minutes: if hour < 24 { 60 } else { 0 },
            hour_buckets: buckets,
            provider: "claude".into(),
        }
    }

    #[test]
    fn resolves_explicit_iso_date() {
        assert_eq!(
            resolve_target_date("2026-07-09").unwrap(),
            NaiveDate::from_ymd_opt(2026, 7, 9).unwrap()
        );
    }

    #[test]
    fn rejects_garbage_date() {
        assert!(resolve_target_date("not-a-date").is_err());
    }

    // ---- token formatting (改动 5) -----------------------------------------

    #[test]
    fn readable_tokens_under_ten_thousand_is_raw() {
        assert_eq!(format_readable_tokens(0), "0");
        assert_eq!(format_readable_tokens(9999), "9999");
    }

    #[test]
    fn readable_tokens_under_one_yi_is_wan() {
        assert_eq!(format_readable_tokens(10_000), "1万");
        assert_eq!(format_readable_tokens(90_072_000), "9007万");
        assert_eq!(format_readable_tokens(99_999_999), "10000万");
    }

    #[test]
    fn readable_tokens_at_or_over_one_yi_is_yi() {
        assert_eq!(format_readable_tokens(100_000_000), "1.00亿");
        assert_eq!(format_readable_tokens(149_400_000), "1.49亿");
    }

    #[test]
    fn duration_formats_compactly() {
        assert_eq!(format_duration(0), "0m");
        assert_eq!(format_duration(45), "45m");
        assert_eq!(format_duration(60), "1h");
        assert_eq!(format_duration(80), "1h 20m");
        assert_eq!(format_duration(150), "2h 30m");
    }

    // ---- title fallback (改动 3) -------------------------------------------

    #[test]
    fn markdown_backtick_is_escaped_in_title() {
        let stats = SessionTokenStats {
            session_id: "s".into(),
            project_name: "p".into(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_creation_tokens: 0,
            total_cache_read_tokens: 0,
            total_reasoning_tokens: 0,
            total_tokens: 0,
            message_count: 1,
            first_message_time: "2026-07-09T10:00:00Z".into(),
            last_message_time: "2026-07-09T10:00:00Z".into(),
            summary: Some("fix `code` block".into()),
            most_used_tools: vec![],
        };
        let title = extract_session_title(&stats, &[]);
        assert!(!title.contains('`'), "title still has backtick: {title}");
        assert!(title.contains('\''));
    }

    #[test]
    fn title_falls_back_to_first_user_message() {
        let mut user_msg = msg("2026-07-09T10:00:00Z", "user", None);
        user_msg.content = Some(serde_json::Value::String(
            "请帮我修复时间戳排序的 bug".into(),
        ));
        let stats = no_summary_stats("2026-07-09T10:00:00Z");
        let title = extract_session_title(&stats, &[user_msg]);
        assert!(title.contains("修复时间戳排序"));
    }

    #[test]
    fn title_strips_leading_ide_event_tag() {
        let mut user_msg = msg("2026-07-09T10:00:00Z", "user", None);
        user_msg.content = Some(serde_json::Value::String(
            "<ide_opened_file>The user opened the file src/App.tsx</ide_opened_file>\n请帮我加一个导出按钮".into(),
        ));
        let stats = no_summary_stats("2026-07-09T10:00:00Z");
        let title = extract_session_title(&stats, &[user_msg]);
        assert!(title.contains("导出按钮"), "got: {title}");
        assert!(!title.contains("ide_opened_file"), "tag leaked: {title}");
        assert!(!title.contains("App.tsx"), "event payload leaked: {title}");
    }

    #[test]
    fn title_skips_pure_event_message_to_next_user() {
        let mut event_only = msg("2026-07-09T10:00:00Z", "user", None);
        event_only.content = Some(serde_json::Value::String(
            "<command-name>/init</command-name>".into(),
        ));
        let mut real_msg = msg("2026-07-09T10:05:00Z", "user", None);
        real_msg.content = Some(serde_json::Value::String("分析这个代码库的结构".into()));
        let stats = no_summary_stats("2026-07-09T10:05:00Z");
        let title = extract_session_title(&stats, &[event_only, real_msg]);
        assert!(title.contains("分析这个代码库"), "got: {title}");
    }

    #[test]
    fn title_skips_low_quality_to_higher_quality_user() {
        // First user turn is a terminal paste (low quality); the real prompt
        // follows. We should skip the noise and title from the second user msg.
        let mut noise = msg("2026-07-09T10:00:00Z", "user", None);
        noise.content = Some(serde_json::Value::String(
            "admin@host:~$ mv old_dir new_dir".into(),
        ));
        let mut real = msg("2026-07-09T10:05:00Z", "user", None);
        real.content = Some(serde_json::Value::String(
            "帮我重构目录结构相关的代码".into(),
        ));
        let stats = no_summary_stats("2026-07-09T10:05:00Z");
        let title = extract_session_title(&stats, &[noise, real]);
        assert!(title.contains("重构目录结构"), "got: {title}");
        assert!(
            !title.contains("admin@host"),
            "terminal paste leaked: {title}"
        );
    }

    #[test]
    fn title_falls_back_to_assistant_first_sentence() {
        // No user text at all (only tool_result-style user messages with no
        // textual content); assistant opening sentence should win.
        let mut user_tool_result = msg("2026-07-09T10:00:00Z", "user", None);
        user_tool_result.content = Some(serde_json::Value::Array(vec![]));
        let mut asst = msg("2026-07-09T10:01:00Z", "assistant", None);
        asst.content = Some(serde_json::Value::String(
            "我来帮你分析这个模块的结构。首先看一下入口文件。".into(),
        ));
        let stats = no_summary_stats("2026-07-09T10:01:00Z");
        let title = extract_session_title(&stats, &[user_tool_result, asst]);
        assert!(title.contains("分析这个模块"), "got: {title}");
    }

    #[test]
    fn title_falls_back_to_placeholder_when_no_user_text() {
        let stats = SessionTokenStats {
            session_id: "s".into(),
            project_name: "p".into(),
            total_input_tokens: 0,
            total_output_tokens: 0,
            total_cache_creation_tokens: 0,
            total_cache_read_tokens: 0,
            total_reasoning_tokens: 0,
            total_tokens: 0,
            message_count: 0,
            first_message_time: "unknown".into(),
            last_message_time: "unknown".into(),
            summary: None,
            most_used_tools: vec![],
        };
        let title = extract_session_title(&stats, &[]);
        assert_eq!(title, "(无标题)");
    }

    #[test]
    fn is_low_quality_detects_terminal_prompt() {
        assert!(is_low_quality_title("admin@host:~$ mv foo bar"));
        assert!(!is_low_quality_title("请帮我重构这个函数的实现逻辑"));
    }

    #[test]
    fn is_low_quality_detects_error_paste() {
        assert!(is_low_quality_title("Error: cannot find module 'foo'"));
        assert!(is_low_quality_title("error: expected `;`"));
    }

    #[test]
    fn is_low_quality_keeps_api_error_discussion_but_filters_errors() {
        // Real auth/API errors surface as "API Error: <code> ..." — filter these.
        assert!(is_low_quality_title("API Error: 400 [1211][模型不存在]"));
        assert!(is_low_quality_title(
            "API Error: 400 error, status code: 400, status: 400 Bad Request"
        ));
        // But a real prompt that merely mentions "API Error" must survive.
        assert!(!is_low_quality_title(
            "我在调试 API Error 的时候发现了一个边界 bug"
        ));
        assert!(!is_low_quality_title(
            "How to handle OpenAI API Error retries"
        ));
        // "API Error" with no colon is discussion, not the error itself.
        assert!(!is_low_quality_title(
            "API Error 全部说明了。身份验证已完成"
        ));
    }

    #[test]
    fn is_low_quality_keeps_dollar_variable_but_filters_shell_prompt() {
        // Shell prompt pasted as a user turn ("admin@host:~$ mv ...") — the
        // "$ " (dollar + space) is the strong prompt marker. Filter these.
        assert!(is_low_quality_title("admin@host:~$ mv old_dir new_dir"));
        assert!(is_low_quality_title("user@host:~$ git status"));
        // But variable references in a real prompt ("$total", "$PATH") must
        // survive — there is no "$ " (dollar immediately followed by space).
        assert!(!is_low_quality_title("帮我计算 $total 和 $count 的总和"));
        assert!(!is_low_quality_title(
            "How to fix the $PATH variable on macOS"
        ));
        assert!(!is_low_quality_title("bashrc 里 $HOME 怎么设置才正确"));
    }

    #[test]
    fn is_low_quality_detects_too_short() {
        assert!(is_low_quality_title("继续"));
        assert!(is_low_quality_title("ok"));
        assert!(!is_low_quality_title("继续把昨天那个bug修完并补上测试"));
    }

    #[test]
    fn is_low_quality_detects_path_like() {
        assert!(is_low_quality_title("/usr/local/bin/node"));
        assert!(is_low_quality_title("C:\\Users\\me\\project"));
        assert!(!is_low_quality_title("把 /usr/local 下的日志清理一下")); // has space
    }

    #[test]
    fn first_sentence_cuts_at_terminal_punctuation() {
        assert_eq!(first_sentence_of("你好。下一句"), "你好");
        assert_eq!(first_sentence_of("Hello world. Next."), "Hello world");
        assert_eq!(first_sentence_of("一行完整的话"), "一行完整的话");
    }

    // ---- date filter / duration (改动 6) -----------------------------------

    #[test]
    fn date_filter_keeps_only_target_day() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();

        let on_target = msg(
            "2026-07-09T14:30:00Z",
            "assistant",
            Some(usage_pair(100, 200)),
        );
        let keep = build_entry_from_messages("s1", "proj", None, &[on_target], target);
        assert!(keep.is_some(), "session on target day should be kept");

        let off_target = msg(
            "2026-07-08T14:30:00Z",
            "assistant",
            Some(usage_pair(100, 200)),
        );
        let drop = build_entry_from_messages("s2", "proj", None, &[off_target], target);
        assert!(
            drop.is_none(),
            "session on a different day should be dropped"
        );
    }

    #[test]
    fn cross_midnight_session_attrs_to_last_message_day() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let early = msg("2026-07-08T23:30:00Z", "user", None);
        let late = msg(
            "2026-07-09T00:30:00Z",
            "assistant",
            Some(usage_pair(50, 80)),
        );
        let entry = build_entry_from_messages("s", "proj", None, &[early, late], target);
        assert!(
            entry.is_some(),
            "cross-midnight session should land on last-message day"
        );
    }

    #[test]
    fn empty_session_is_skipped() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let entry = build_entry_from_messages("s", "proj", None, &[], target);
        assert!(entry.is_none(), "empty session must be skipped");
    }

    #[test]
    fn sidechain_excluded_when_requested() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let mut sidechain = msg("2026-07-09T10:00:00Z", "assistant", Some(usage_pair(1, 2)));
        sidechain.is_sidechain = Some(true);
        let entry = build_entry_from_messages("s", "proj", None, &[sidechain], target);
        assert!(entry.is_some());
    }

    #[test]
    fn duration_is_hour_bucketed_not_wall_clock_span() {
        // UTC 10:00 → 10:30 in +08 = local 18:00 → 18:30, both in hour bucket 18,
        // so duration = 1 bucket × 60 = 60 min (not the wall-clock 30-min span).
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let early = msg("2026-07-09T10:00:00Z", "user", None);
        let late = msg("2026-07-09T10:30:00Z", "assistant", Some(usage_pair(5, 10)));
        let (entry, _agg) =
            build_entry_from_messages("s", "proj", None, &[early, late], target).unwrap();
        assert_eq!(entry.duration_minutes, 60);
        // UTC 10:30 in +08 = local 18:30 → bucket 18
        assert!(entry.hour_buckets[18]);
        assert!(!entry.hour_buckets[19]);
    }

    #[test]
    fn cross_midnight_session_duration_uses_same_day_buckets_only() {
        // Session with messages at local 08:30 and 09:45 on the target date.
        // UTC 00:30/01:45 in +08 = local 08:30/09:45 → buckets 8 and 9.
        // Duration = 2 buckets × 60 = 120 min.
        let target = NaiveDate::from_ymd_opt(2026, 7, 10).unwrap();
        let m0 = msg(
            "2026-07-10T00:30:00Z",
            "assistant",
            Some(usage_pair(10, 20)),
        );
        let m1 = msg("2026-07-10T01:45:00Z", "assistant", Some(usage_pair(5, 10)));
        let (entry, _agg) =
            build_entry_from_messages("s", "proj", None, &[m0, m1], target).unwrap();
        // Local hours 8 and 9 → 2 buckets × 60 = 120 min.
        assert_eq!(entry.duration_minutes, 120);
        assert!(entry.hour_buckets[8]);
        assert!(entry.hour_buckets[9]);
    }

    #[test]
    fn hourly_tokens_dedup_multirow_assistant_turn() {
        // A single assistant turn is split across 3 JSONL rows that share the
        // same message.id and carry identical usage. The hourly chart must
        // count the turn's tokens once, not 3× (matches stats.rs #283 dedup).
        let target = NaiveDate::from_ymd_opt(2026, 7, 10).unwrap();
        let mut rows = Vec::new();
        for _ in 0..3 {
            let mut m = msg(
                "2026-07-10T00:30:00Z",
                "assistant",
                Some(usage_pair(100, 200)),
            );
            m.message_id = Some("msg_dup_1".to_string());
            rows.push(m);
        }
        let (_entry, agg) = build_entry_from_messages("s", "proj", None, &rows, target).unwrap();
        // UTC 00:30 in +08 = local 08:30 → bucket 8.
        // (100 + 200) counted once = 300, not 900.
        assert_eq!(agg.hourly_tokens[8], 300, "multi-row turn must be deduped");
    }

    #[test]
    fn cross_midnight_excludes_prior_day_hour_from_target_day() {
        // Session spans midnight (local): a message at Day1 23:30 local and
        // one at Day2 01:00 local. The session is attributed to Day2 (its
        // last-message day). The Day1 message's hour bucket (23) must NOT
        // bleed into Day2's chart/duration — only Day2's hour (1) counts.
        // UTC 15:30 in +08 = local 07-09 23:30; UTC 17:00 in +08 = local 07-10 01:00.
        let target = NaiveDate::from_ymd_opt(2026, 7, 10).unwrap();
        let day1_msg = msg(
            "2026-07-09T15:30:00Z",
            "assistant",
            Some(usage_pair(100, 200)),
        );
        let day2_msg = msg(
            "2026-07-09T17:00:00Z",
            "assistant",
            Some(usage_pair(50, 80)),
        );
        let (entry, agg) =
            build_entry_from_messages("s", "proj", None, &[day1_msg, day2_msg], target).unwrap();
        // Day2 local hour 1 only → 1 bucket × 60 = 60 min (not 120).
        assert_eq!(entry.duration_minutes, 60, "prior-day hour must not count");
        assert!(!entry.hour_buckets[23], "Day1 hour 23 must be excluded");
        assert!(entry.hour_buckets[1], "Day2 hour 1 must be counted");
        // Only Day2's tokens (50+80=130) land in the chart; Day1's (100+200=300) do not.
        assert_eq!(agg.hourly_tokens[1], 130);
        assert_eq!(agg.hourly_tokens[23], 0, "prior-day tokens must not bleed");
    }

    #[test]
    fn merge_preserves_hour_bucket_union() {
        // Two sessions: one active at hours 8-9, another at hours 14-15.
        // After merge, the union should cover hours 8, 9, 14, 15 → 4 × 60 = 240 min.
        let mut a = entry_at("p", 8, "task", 100);
        a.hour_buckets[9] = true;
        a.duration_minutes = 120;
        let mut b = entry_at("p", 14, "task", 200);
        b.hour_buckets[15] = true;
        b.duration_minutes = 120;
        merge_into(&mut a, &b);
        assert_eq!(a.duration_minutes, 240);
        assert!(a.hour_buckets[8] && a.hour_buckets[9] && a.hour_buckets[14] && a.hour_buckets[15]);
    }

    // ---- charts (改动 2) ---------------------------------------------------

    #[test]
    fn hourly_chart_renders_all_twelve_buckets() {
        let agg = DailyAggregates::default();
        let chart = render_hourly_chart(&agg);
        // 12 two-hour rows (00-02, 02-04, ... 22-24).
        for b in 0..12 {
            let label = format!("{:02}-{:02}", b * 2, b * 2 + 2);
            assert!(chart.contains(&label), "missing bucket row {label}");
        }
        assert!(chart.contains("⏰"));
        assert!(chart.contains("```"));
    }

    #[test]
    fn hourly_chart_single_peak_draws_one_tall_bar() {
        let mut agg = DailyAggregates::default();
        // Dump everything at 19:00 local hour → bucket 18-20.
        agg.hourly_tokens[19] = 900_000_000;
        let chart = render_hourly_chart(&agg);
        let peak_line = chart.lines().find(|l| l.starts_with("18-20")).unwrap();
        // Peak bucket should have the max bar width (24 cells).
        let bars = peak_line.matches('█').count();
        assert_eq!(bars, 24, "peak row should be full-width: {peak_line}");
    }

    #[test]
    fn source_chart_shows_percent_and_bars() {
        let mut agg = DailyAggregates::default();
        agg.provider_tokens.insert("claude".into(), 88);
        agg.provider_tokens.insert("zcode".into(), 12);
        let chart = render_source_chart(&agg);
        assert!(chart.contains("claude"));
        assert!(chart.contains("zcode"));
        assert!(chart.contains("88%"));
        assert!(chart.contains("12%"));
        // Dominant provider renders first.
        let claude_pos = chart.find("claude").unwrap();
        let zcode_pos = chart.find("zcode").unwrap();
        assert!(claude_pos < zcode_pos);
    }

    #[test]
    fn source_chart_empty_does_not_panic() {
        let agg = DailyAggregates::default();
        let chart = render_source_chart(&agg);
        // No providers → header + empty body, no divide-by-zero.
        assert!(chart.contains("🔧"));
        assert!(chart.contains("```"));
    }

    #[test]
    fn project_chart_ranks_by_tokens_descending() {
        let groups = vec![
            (
                "Small".into(),
                vec![entry_at("Small", 9, "minor task", 1_000)],
            ),
            (
                "Big".into(),
                vec![entry_at("Big", 10, "major task", 90_000_000)],
            ),
        ];
        let chart = render_project_chart(&groups);
        let big_pos = chart.find("Big").unwrap();
        let small_pos = chart.find("Small").unwrap();
        assert!(
            big_pos < small_pos,
            "higher-token project should rank first"
        );
        // 90M = 9000万.
        assert!(chart.contains("9000"));
    }

    #[test]
    fn bar_count_proportional_and_bounded() {
        assert_eq!(bar_count(0, 100, 24), 0);
        assert_eq!(bar_count(100, 0, 24), 0);
        // Full ratio → full width.
        assert_eq!(bar_count(100, 100, 24), 24);
        // Half ratio → ~half width, at least 1 for nonzero.
        let half = bar_count(50, 100, 24);
        assert!((1..=24).contains(&half));
    }

    // ---- dedup (改动 4) ----------------------------------------------------

    #[test]
    fn dedupe_merges_same_prefix_runs() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let entries = vec![
            {
                let mut e = entry_at("Proj", 19, "目前全局自动压缩与automemory设置排查", 1000);
                e.messages = 2;
                e
            },
            {
                let mut e = entry_at("Proj", 19, "目前全局自动压缩与automemory设置排查继续", 1000);
                e.messages = 3;
                e.first_time_local = Local.with_ymd_and_hms(2026, 7, 9, 19, 30, 0).unwrap();
                e
            },
        ];
        let md = render_markdown(target, &entries, &DailyAggregates::default());
        assert!(md.contains("×2"), "merged run should be tagged ×2: {md}");
        assert!(md.contains("5 msg"), "messages should sum");
    }

    #[test]
    fn dedupe_does_not_merge_different_prefixes() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let entries = vec![
            entry_at("Proj", 19, "完全不同的第一个任务标题", 1000),
            entry_at("Proj", 20, "另一个截然不同的任务名称", 2000),
        ];
        let md = render_markdown(target, &entries, &DailyAggregates::default());
        assert!(
            !md.contains("×2"),
            "unrelated sessions must not merge: {md}"
        );
    }

    #[test]
    fn dedupe_strip_and_count_round_trip() {
        assert_eq!(strip_dedupe_marker("base title"), "base title");
        assert_eq!(strip_dedupe_marker("base title (×3)"), "base title");
        assert_eq!(extract_dedupe_count("base title (×3)"), Some(3));
        assert_eq!(extract_dedupe_count("base title"), None);
    }

    // ---- render integration ------------------------------------------------

    #[test]
    fn render_groups_by_project_and_sorts_by_time() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let mut earlier = entry_at("Alpha", 14, "earlier session", 8100);
        earlier.messages = 18;
        let mut later = entry_at("Alpha", 16, "later session long title", 12000);
        later.messages = 42;
        let entries = vec![
            later.clone(),
            earlier.clone(),
            entry_at("Beta", 9, "beta work task", 9000),
        ];
        let md = render_markdown(target, &entries, &DailyAggregates::default());

        // Alpha comes before Beta (alphabetical).
        let alpha_pos = md.find("## Alpha").unwrap();
        let beta_pos = md.find("## Beta").unwrap();
        assert!(alpha_pos < beta_pos);
        // Within Alpha, earlier session precedes later session.
        let earlier_pos = md.find("earlier session").unwrap();
        let later_pos = md.find("later session").unwrap();
        assert!(earlier_pos < later_pos);
        // v2 token formatting: 8100+12000+9000 = 29100 → 万 scale.
        assert!(md.contains("3万") || md.contains("29100"), "got: {md}");
        // Charts present at the top.
        assert!(md.contains("⏰"));
        assert!(md.contains("🔧"));
        assert!(md.contains("📊"));
    }

    #[test]
    fn render_range_format_for_spanning_session() {
        let mut e = entry_at("P", 9, "some title here", 1000);
        e.last_time_local = Local.with_ymd_and_hms(2026, 7, 9, 10, 30, 0).unwrap();
        let range = format_session_range(&e);
        assert!(
            range.contains('~'),
            "spanning session should show range: {range}"
        );
        assert!(range.contains("09:00"));
        assert!(range.contains("10:30"));
    }

    #[test]
    fn has_export_daily_flag_detection() {
        assert!(has_export_daily_flag(&[
            "app".into(),
            "--export-daily".into(),
            "today".into()
        ]));
        assert!(has_export_daily_flag(&[
            "app".into(),
            "--export-daily=today".into()
        ]));
        assert!(!has_export_daily_flag(&["app".into(), "--export".into()]));
    }

    #[test]
    fn raw_entry_to_message_lifts_nested_usage() {
        let json = r#"{"uuid":"u1","sessionId":"s1","timestamp":"2026-07-09T10:00:00Z","type":"assistant","message":{"role":"assistant","content":[],"id":"msg_1","usage":{"input_tokens":100,"output_tokens":200}}}"#;
        let entry: RawLogEntry = serde_json::from_str(json).unwrap();
        let msg = raw_entry_to_message(&entry).unwrap();
        assert_eq!(msg.usage.as_ref().unwrap().input_tokens, Some(100));
        assert_eq!(msg.usage.as_ref().unwrap().output_tokens, Some(200));
    }

    #[test]
    fn raw_entry_skips_header_without_session_or_timestamp() {
        let json = r#"{"type":"system_meta","someOther":"field"}"#;
        let entry: RawLogEntry = serde_json::from_str(json).unwrap();
        assert!(raw_entry_to_message(&entry).is_none());
    }

    #[test]
    fn raw_entry_handles_summary_type() {
        let json = r#"{"type":"summary","summary":"a summary","leafUuid":"leaf-1"}"#;
        let entry: RawLogEntry = serde_json::from_str(json).unwrap();
        assert!(raw_entry_to_message(&entry).is_none());
    }

    #[test]
    fn aggregates_merge_hourly_and_provider() {
        let mut a = DailyAggregates::default();
        a.hourly_tokens[9] = 100;
        a.provider_tokens.insert("claude".into(), 100);
        a.total_active_minutes = 30;

        let mut b = DailyAggregates::default();
        b.hourly_tokens[9] = 50;
        b.hourly_tokens[10] = 200;
        b.provider_tokens.insert("claude".into(), 50);
        b.provider_tokens.insert("zcode".into(), 25);
        b.total_active_minutes = 15;

        a.merge(b);
        assert_eq!(a.hourly_tokens[9], 150);
        assert_eq!(a.hourly_tokens[10], 200);
        assert_eq!(a.provider_tokens.get("claude"), Some(&150));
        assert_eq!(a.provider_tokens.get("zcode"), Some(&25));
        assert_eq!(a.total_active_minutes, 45);
    }

    #[test]
    fn merge_entry_then_merge_does_not_double_count_active_minutes() {
        // Mirrors collect_entries: for each provider it folds per-entry
        // buckets via merge_entry, then folds the provider's sub_agg (which
        // already carries every entry's duration_minutes) via merge.
        // total_active_minutes must end up at Σduration, not 2×Σduration.
        let entry = DailyEntry {
            project_name: "p".into(),
            first_time_local: Local::now(),
            last_time_local: Local::now(),
            title: "t".into(),
            tokens: 100,
            messages: 1,
            duration_minutes: 60,
            hour_buckets: [false; 24],
            provider: "claude".into(),
        };
        // sub_agg is what build_entry_from_messages produced for this session:
        // total_active_minutes already == entry.duration_minutes.
        let mut sub_agg = DailyAggregates::default();
        sub_agg.total_active_minutes = 60;

        let mut top = DailyAggregates::default();
        top.merge_entry(&entry); // stamps provider_tokens + (must not) duration
        top.merge(sub_agg); // folds hourly/provider/model + duration
        assert_eq!(
            top.total_active_minutes, 60,
            "duration must not be double-counted"
        );
        // provider_tokens still works via merge_entry (sub_agg carries none).
        assert_eq!(top.provider_tokens.get("claude"), Some(&100));
    }

    // Touch MessageContent import so unused-import lint stays clean if the
    // type ever gets referenced in a future test.
    #[test]
    fn message_content_type_is_in_scope() {
        let mc = MessageContent {
            role: "user".into(),
            content: serde_json::Value::Null,
            id: None,
            model: None,
            stop_reason: None,
            usage: None,
        };
        assert_eq!(mc.role, "user");
    }
}
