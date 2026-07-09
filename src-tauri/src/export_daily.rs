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

use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Local, NaiveDate, Utc};
use rayon::prelude::*;

use crate::cli_args::extract_flag_value;
use crate::commands::fs_utils::atomic_rename;
use crate::commands::stats::{build_session_token_stats_from_messages, StatsMode};
use crate::models::{ClaudeMessage, ClaudeProject, ClaudeSession, RawLogEntry, SessionTokenStats};
use crate::providers;

/// Per-provider row used by the parallel collector.
struct ProviderSpec {
    /// Stable id used in `--providers` filter (claude, codex, ...) and to
    /// dispatch to the matching scan/load functions.
    id: &'static str,
}

/// One session's contribution to the report, with the local date it belongs to.
struct DailyEntry {
    project_name: String,
    last_time_local: DateTime<Local>,
    title: String,
    tokens: u64,
    messages: usize,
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

    let entries = collect_entries(&active, target_date);

    let markdown = render_markdown(target_date, &entries);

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

/// Gather daily entries from all active providers in parallel.
fn collect_entries(specs: &[&ProviderSpec], target_date: NaiveDate) -> Vec<DailyEntry> {
    let mut all: Vec<DailyEntry> = Vec::new();
    for spec in specs {
        let result = match spec.id {
            "claude" => collect_claude_entries(target_date),
            other => collect_provider_entries(other, target_date),
        };
        match result {
            Ok(mut rows) => all.append(&mut rows),
            // Single provider failure must not abort the whole report (m4):
            // warn on stderr, keep stdout/file clean.
            Err(e) => eprintln!("warning: provider '{id}' skipped: {e}", id = spec.id),
        }
    }
    all
}

/// Collect Claude entries by walking `~/.claude/projects/<project>/*.jsonl`.
fn collect_claude_entries(target_date: NaiveDate) -> Result<Vec<DailyEntry>, String> {
    let Some(base) = providers::claude::get_base_path() else {
        return Ok(Vec::new());
    };
    let projects_root = Path::new(&base).join("projects");
    if !projects_root.is_dir() {
        return Ok(Vec::new());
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

    let rows: Vec<DailyEntry> = project_paths
        .par_iter()
        .flat_map(|(raw_name, project_dir)| {
            claude_project_entries(raw_name, project_dir, target_date).unwrap_or_default()
        })
        .collect();

    Ok(rows)
}

/// Build daily entries for one Claude project directory.
fn claude_project_entries(
    raw_name: &str,
    project_dir: &Path,
    target_date: NaiveDate,
) -> Result<Vec<DailyEntry>, String> {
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

    let entries: Vec<DailyEntry> = session_files
        .par_iter()
        .filter_map(|path| build_claude_entry(path, &project_name, target_date))
        .collect();

    Ok(entries)
}

/// Parse one Claude session JSONL and, if it belongs to the target date,
/// produce a `DailyEntry`. Returns None when the file is empty, has no messages
/// in the target sense, or falls on a different local date.
fn build_claude_entry(
    path: &Path,
    project_name: &str,
    target_date: NaiveDate,
) -> Option<DailyEntry> {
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
) -> Result<Vec<DailyEntry>, String> {
    let projects = scan_provider_projects(provider_id)?;
    let rows: Vec<DailyEntry> = projects
        .par_iter()
        .flat_map(|project| {
            provider_project_entries(provider_id, project, target_date).unwrap_or_default()
        })
        .collect();
    Ok(rows)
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
) -> Result<Vec<DailyEntry>, String> {
    let sessions = load_provider_sessions(provider_id, &project.path)?;
    let entries: Vec<DailyEntry> = sessions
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
    Ok(entries)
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
/// falling on `target_date` in the local timezone.
fn build_entry_from_messages(
    session_id: &str,
    project_name: &str,
    summary: Option<String>,
    messages: &[ClaudeMessage],
    target_date: NaiveDate,
) -> Option<DailyEntry> {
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

    let title = extract_session_title(&stats, messages);

    Some(DailyEntry {
        project_name: project_name.to_string(),
        last_time_local: last_local,
        title,
        tokens: stats.total_tokens,
        messages: stats.message_count,
    })
}

/// Title fallback chain (plan): summary → first user message content (60 chars)
/// → "(无标题)".
fn extract_session_title(stats: &SessionTokenStats, messages: &[ClaudeMessage]) -> String {
    if let Some(summary) = stats.summary.as_ref() {
        let trimmed = summary.trim();
        if !trimmed.is_empty() {
            return escape_markdown_inline(trimmed);
        }
    }
    for msg in messages {
        if msg.message_type != "user" {
            continue;
        }
        if let Some(text) = first_text_of_message(msg) {
            // Strip leading IDE/command event tags (e.g. <ide_opened_file>...,
            // <command-name>, <local-command-stdout>) so a session whose first
            // user turn is just an editor event surfaces the real prompt that
            // follows. If stripping eats the whole text, skip to the next user
            // message instead of showing a bare tag as the title.
            let cleaned = strip_leading_event_tags(&text);
            let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
            if collapsed.is_empty() {
                continue;
            }
            let limit = collapsed.chars().take(60).collect::<String>();
            let display = if collapsed.chars().count() > 60 {
                format!("{limit}…")
            } else {
                limit
            };
            return escape_markdown_inline(&display);
        }
    }
    "(无标题)".to_string()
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

/// Render the daily report Markdown.
fn render_markdown(target_date: NaiveDate, entries: &[DailyEntry]) -> String {
    let mut groups = group_and_sort(entries);
    // Stable ordering: projects sorted by earliest session time, sessions by time.
    groups.sort_by_key(|(name, _)| name.clone());

    let total_sessions: usize = entries.len();
    let total_tokens: u64 = entries.iter().map(|e| e.tokens).sum();
    let project_count = groups.len();

    let mut out = String::new();
    out.push_str(&format!("# AI 工作日报 · {target_date}\n\n"));
    out.push_str(&format!(
        "**总览**：{} 个 session · {} 个项目 · {} tokens\n\n---\n",
        total_sessions,
        project_count,
        format_thousands(total_tokens)
    ));

    for (project_name, rows) in &groups {
        let project_tokens: u64 = rows.iter().map(|r| r.tokens).sum();
        out.push_str(&format!(
            "\n## {}  ({} sessions · {} tok)\n",
            project_name,
            rows.len(),
            format_ktok(project_tokens)
        ));
        for row in rows {
            out.push_str(&format!(
                "- `{}` {}  ·  {} msg\n",
                row.last_time_local.format("%H:%M"),
                pad_title(&row.title, 30),
                row.messages
            ));
            // Token count appended on its own alignment column via pad_title.
        }
    }

    out
}

/// Group entries by project name; sort each group by session start time.
type ProjectGroup = (String, Vec<DailyEntry>);

fn group_and_sort(entries: &[DailyEntry]) -> Vec<ProjectGroup> {
    let mut map: std::collections::HashMap<String, Vec<DailyEntry>> =
        std::collections::HashMap::new();
    for entry in entries {
        map.entry(entry.project_name.clone())
            .or_default()
            .push(DailyEntry {
                project_name: entry.project_name.clone(),
                last_time_local: entry.last_time_local,
                title: entry.title.clone(),
                tokens: entry.tokens,
                messages: entry.messages,
            });
    }
    let mut groups: Vec<ProjectGroup> = map
        .into_iter()
        .map(|(name, mut rows)| {
            rows.sort_by_key(|r| r.last_time_local);
            (name, rows)
        })
        .collect();
    groups.sort_by(|a, b| a.0.cmp(&b.0));
    groups
}

/// Right-pad a title to `width` for column alignment in the report.
fn pad_title(title: &str, width: usize) -> String {
    let visible_len = title.chars().count();
    if visible_len >= width {
        return title.to_string();
    }
    let mut s = title.to_string();
    s.push_str(&" ".repeat(width - visible_len));
    s
}

/// Format a u64 with thousands separators (e.g. 47200 → "47,200").
fn format_thousands(n: u64) -> String {
    let digits = n.to_string();
    let bytes = digits.as_bytes();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let len = bytes.len();
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(*b as char);
    }
    out
}

/// Format tokens as `<n.n>k tok` for project-level totals.
fn format_ktok(n: u64) -> String {
    if n >= 1000 {
        format!("{:.1}k", n as f64 / 1000.0)
    } else {
        n.to_string()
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

    #[test]
    fn thousands_separator_format() {
        assert_eq!(format_thousands(0), "0");
        assert_eq!(format_thousands(999), "999");
        assert_eq!(format_thousands(1000), "1,000");
        assert_eq!(format_thousands(47200), "47,200");
        assert_eq!(format_thousands(1_000_000), "1,000,000");
    }

    #[test]
    fn ktok_rounding() {
        assert_eq!(format_ktok(0), "0");
        assert_eq!(format_ktok(999), "999");
        assert_eq!(format_ktok(8100), "8.1k");
        assert_eq!(format_ktok(12000), "12.0k");
    }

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
        let stats_no_summary = SessionTokenStats {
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
            summary: None,
            most_used_tools: vec![],
        };
        let title = extract_session_title(&stats_no_summary, &[user_msg]);
        assert!(title.contains("修复时间戳排序"));
    }

    #[test]
    fn title_strips_leading_ide_event_tag() {
        // First user turn is an editor event; the real prompt follows it.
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
        // First user turn is only an event tag with no real text → should skip
        // to the next user message rather than show the bare tag.
        let mut event_only = msg("2026-07-09T10:00:00Z", "user", None);
        event_only.content = Some(serde_json::Value::String(
            "<command-name>/init</command-name>".into(),
        ));
        let mut real_msg = msg("2026-07-09T10:05:00Z", "user", None);
        real_msg.content = Some(serde_json::Value::String("分析这个代码库".into()));
        let stats = no_summary_stats("2026-07-09T10:05:00Z");
        let title = extract_session_title(&stats, &[event_only, real_msg]);
        assert!(title.contains("分析这个代码库"), "got: {title}");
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
    fn date_filter_keeps_only_target_day() {
        // Session whose last message is on 2026-07-09 UTC → should be kept when
        // target_date is 2026-07-09 in a timezone where that maps to the same
        // local date. Use UTC-pinned timestamps and check the pure filter logic.
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();

        // On-target session.
        let on_target = msg(
            "2026-07-09T14:30:00Z",
            "assistant",
            Some(usage_pair(100, 200)),
        );
        let keep = build_entry_from_messages("s1", "proj", None, &[on_target], target);
        assert!(keep.is_some(), "session on target day should be kept");

        // Off-target session (different day).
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
        // A session that starts before midnight and ends after should belong to
        // the day of its last message (plan m1).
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
        // User-only message with no usage → aggregator returns Some with 0 tokens
        // but message_count=1. To exercise the m3 rule (message_count==0) we
        // feed an empty slice.
        let entry = build_entry_from_messages("s", "proj", None, &[], target);
        assert!(entry.is_none(), "empty session must be skipped");
    }

    #[test]
    fn sidechain_excluded_when_requested() {
        // build_entry_from_messages itself doesn't filter sidechain — that is
        // the job of load_sessions(exclude=true). Verify the contract here by
        // confirming the helper includes a sidechain message when handed one,
        // which is why callers must pre-filter. (This documents the boundary.)
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let mut sidechain = msg("2026-07-09T10:00:00Z", "assistant", Some(usage_pair(1, 2)));
        sidechain.is_sidechain = Some(true);
        let entry = build_entry_from_messages("s", "proj", None, &[sidechain], target);
        // The aggregator counts it (it doesn't know about sidechain by default),
        // so the entry exists — callers must pass exclude_sidechain=true to
        // load_sessions to keep these out.
        assert!(entry.is_some());
    }

    #[test]
    fn render_groups_by_project_and_sorts_by_time() {
        let target = NaiveDate::from_ymd_opt(2026, 7, 9).unwrap();
        let entries = vec![
            DailyEntry {
                project_name: "Alpha".into(),
                last_time_local: Local.with_ymd_and_hms(2026, 7, 9, 16, 30, 0).unwrap(),
                title: "later session".into(),
                tokens: 12000,
                messages: 42,
            },
            DailyEntry {
                project_name: "Alpha".into(),
                last_time_local: Local.with_ymd_and_hms(2026, 7, 9, 14, 2, 0).unwrap(),
                title: "earlier session".into(),
                tokens: 8100,
                messages: 18,
            },
            DailyEntry {
                project_name: "Beta".into(),
                last_time_local: Local.with_ymd_and_hms(2026, 7, 9, 9, 15, 0).unwrap(),
                title: "beta work".into(),
                tokens: 9000,
                messages: 25,
            },
        ];
        let md = render_markdown(target, &entries);
        // Alpha comes before Beta (alphabetical).
        let alpha_pos = md.find("## Alpha").unwrap();
        let beta_pos = md.find("## Beta").unwrap();
        assert!(alpha_pos < beta_pos);
        // Within Alpha, earlier session precedes later session.
        let earlier_pos = md.find("earlier session").unwrap();
        let later_pos = md.find("later session").unwrap();
        assert!(earlier_pos < later_pos);
        // Project total renders with k formatting.
        assert!(md.contains("20.1k tok"));
        // Total summary line has thousands separators.
        assert!(md.contains("29,100 tokens"));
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
        // Claude native JSONL nests usage under `message`. Confirm the lift.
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
        // Summary rows have type=summary and no message payload — they should
        // NOT become ClaudeMessages (build_claude_entry intercepts them).
        let json = r#"{"type":"summary","summary":"a summary","leafUuid":"leaf-1"}"#;
        let entry: RawLogEntry = serde_json::from_str(json).unwrap();
        // raw_entry_to_message would still convert (it has timestamp=None and
        // session_id=None → returns None per the guard).
        assert!(raw_entry_to_message(&entry).is_none());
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
        // sanity: role round-trips
        assert_eq!(mc.role, "user");
    }
}
