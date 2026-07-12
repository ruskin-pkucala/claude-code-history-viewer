//! Claude.ai web export provider.
//!
//! Reads Claude.ai's official "Export Account Data" snapshot — a single
//! `conversations.json` (array of conversations, each with `chat_messages`).
//! This is a one-time static export, distinct from Claude Code's per-session
//! JSONL under `~/.claude/projects/`. Displayed as its own provider so the
//! web chats are listed separately in the UI, never mixed into Claude Code.
//!
//! ## Data model
//! - The entire `conversations.json` → **one** `ClaudeProject`.
//! - Each conversation (`uuid` + `chat_messages`) → **one** `ClaudeSession`,
//!   addressed by `claudeweb://<conv_uuid>`.
//!
//! ## Performance
//! `conversations.json` can be large (tens of MB). To keep `load_messages` /
//! `search` at O(single-session) instead of O(total-data), `scan_projects`
//! reads the file once and pre-splits each conversation into
//! `<base>/cache/<conv_uuid>.jsonl` (one converted `ClaudeMessage` per line).
//! Downstream reads then hit a single small file. See `docs/plans/plans/claudeweb-provider-plan.md` §4.3.
//!
//! ## Message identity
//! Claude.ai pairs each human turn with the assistant turn that shares its
//! `parent_message_uuid`, and the assistant message's `uuid` may collide with
//! the preceding human's. To survive the frontend's `uuid`-based dedup
//! (`flattenMessageTree.ts` `new Map(uuid -> msg)`), each converted message
//! gets a synthetic unique uuid `claudeweb-<conv_uuid>-<msg_idx>`, with
//! `parent_uuid` filled linearly from the previous message (depth is always 0
//! in the UI, so a linear chain is sufficient for chronological ordering).

use crate::models::{ClaudeMessage, ClaudeProject, ClaudeSession};
use crate::providers::ProviderInfo;
use crate::utils::{build_provider_message, search_json_value_case_insensitive};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Session-path scheme prefix used to address a conversation.
const SCHEME: &str = "claudeweb://";

/// `lazy:` ceiling for single-file full-parse. The current snapshot is ~34MB;
/// `serde_json` can parse this comfortably. Beyond ~200MB a streaming parser
/// (`serde_json::StreamDeserializer` / manual) should replace whole-file parse.
/// Upgrade trigger: `detect()` warns when the file exceeds this threshold.
const MAX_WHOLE_FILE_PARSE_BYTES: u64 = 200 * 1024 * 1024;

// ============================================================================
// Detection
// ============================================================================

/// Detect the Claude.ai web export at `~/.claude-web/conversations.json`,
/// or under `CLAUDE_WEB_HOME` if set. `is_available` is true only when the
/// conversations file actually exists.
pub fn detect() -> Option<ProviderInfo> {
    let base = get_base_path()?;
    let conv_file = PathBuf::from(&base).join("conversations.json");
    let is_available = conv_file.is_file();
    Some(ProviderInfo {
        id: "claudeweb".to_string(),
        display_name: "Claude.ai".to_string(),
        base_path: base,
        is_available,
    })
}

/// Resolve the Claude.ai web export base directory.
///
/// Order: `CLAUDE_WEB_HOME` (if it is an existing directory) → `~/.claude-web`.
/// Mirrors gemini's `GEMINI_HOME` convention.
pub fn get_base_path() -> Option<String> {
    if let Ok(val) = std::env::var("CLAUDE_WEB_HOME") {
        let p = PathBuf::from(&val);
        if p.is_dir() {
            return Some(val);
        }
    }
    dirs::home_dir().map(|h| h.join(".claude-web").to_string_lossy().to_string())
}

/// Path to the conversations export file for a given base directory.
fn conversations_file(base: &str) -> PathBuf {
    PathBuf::from(base).join("conversations.json")
}

/// Cache directory used for pre-split per-conversation message files.
fn cache_dir(base: &str) -> PathBuf {
    PathBuf::from(base).join("cache")
}

// ============================================================================
// Scan
// ============================================================================

/// Scan the Claude.ai web export: parse `conversations.json`, pre-split each
/// conversation into a cache file, and return a single `ClaudeProject`
/// summarizing all conversations.
pub fn scan_projects() -> Result<Vec<ClaudeProject>, String> {
    let base = get_base_path().ok_or("Could not determine ClaudeWeb base path")?;
    let conv_file = conversations_file(&base);

    if !conv_file.is_file() {
        return Ok(Vec::new());
    }

    // lazy: guard against pathological file sizes that would blow up a
    // whole-file parse; surface it loudly rather than hanging on GBs.
    if let Ok(meta) = fs::metadata(&conv_file) {
        if meta.len() > MAX_WHOLE_FILE_PARSE_BYTES {
            log::warn!(
                "ClaudeWeb: conversations.json is {} bytes (> {}); parse may stall",
                meta.len(),
                MAX_WHOLE_FILE_PARSE_BYTES
            );
        }
    }

    let data = fs::read_to_string(&conv_file)
        .map_err(|e| format!("Failed to read conversations.json: {e}"))?;
    let conversations = serde_json::from_str::<Vec<Value>>(&data)
        .map_err(|e| format!("Failed to parse conversations.json: {e}"))?;

    // Ensure cache dir exists before writing per-conversation splits.
    let cache = cache_dir(&base);
    fs::create_dir_all(&cache).map_err(|e| format!("Failed to create cache dir: {e}"))?;

    let project_path = conv_file.to_string_lossy().to_string();
    let mut sessions = Vec::with_capacity(conversations.len());

    for conv in &conversations {
        let conv_uuid = match conv.get("uuid").and_then(Value::as_str) {
            Some(u) => u.to_string(),
            None => continue,
        };
        if !is_safe_storage_id(&conv_uuid) {
            log::warn!("ClaudeWeb: skipping conversation with unsafe id: {conv_uuid}");
            continue;
        }

        let chat_messages = conv.get("chat_messages").and_then(Value::as_array);
        let message_count = chat_messages.map(Vec::len).unwrap_or(0);

        // Pre-split: write converted messages to <cache>/<conv_uuid>.jsonl.
        let session_meta = write_session_cache(&cache, &conv_uuid, chat_messages);

        let created_at = conv
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let updated_at = conv
            .get("updated_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let (first_time, last_time, has_tool_use) = match &session_meta {
            Some(m) => (m.first_time.clone(), m.last_time.clone(), m.has_tool_use),
            None => (created_at.clone(), updated_at.clone(), false),
        };

        // last_modified prefers the latest message timestamp, falling back to
        // the conversation's updated_at so empty sessions still sort sensibly.
        let last_modified = if last_time.is_empty() {
            updated_at.clone()
        } else {
            last_time.clone()
        };

        let name = conv
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let raw_summary = conv
            .get("summary")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from);

        // Short title for both `project_name` and `summary` — the frontend
        // tree title + search filter reads `summary`, not `project_name`, so
        // the short title must live in `summary`. See `pick_short_title`.
        let title = pick_short_title(
            name.as_deref(),
            raw_summary.as_deref(),
            chat_messages,
            &conv_uuid,
        );

        sessions.push(ClaudeSession {
            session_id: conv_uuid.clone(),
            actual_session_id: conv_uuid.clone(),
            file_path: format!("{SCHEME}{conv_uuid}"),
            project_name: title.clone(),
            message_count,
            first_message_time: first_time,
            last_message_time: last_time,
            last_modified,
            has_tool_use,
            has_errors: false,
            summary: Some(title),
            is_renamed: false,
            provider: Some("claudeweb".to_string()),
            storage_type: Some("json".to_string()),
            entrypoint: None,
        });
    }

    if sessions.is_empty() {
        return Ok(Vec::new());
    }

    let session_count = sessions.len();
    let message_count: usize = sessions.iter().map(|s| s.message_count).sum();
    let last_modified = sessions
        .iter()
        .map(|s| s.last_modified.as_str())
        .max()
        .unwrap_or_default()
        .to_string();

    let project = ClaudeProject {
        name: "Claude.ai".to_string(),
        path: project_path,
        actual_path: conversations_file(&base).to_string_lossy().to_string(),
        session_count,
        message_count,
        last_modified,
        git_info: None,
        provider: Some("claudeweb".to_string()),
        storage_type: Some("json".to_string()),
        custom_directory_label: None,
    };

    Ok(vec![project])
}

/// Load all sessions for the `ClaudeWeb` project. The `project_path` is the
/// `conversations.json` path; we re-parse it to enumerate conversations (cache
/// is rebuilt only during scan, but sessions are cheap to list from the source).
pub fn load_sessions(
    _project_path: &str,
    _exclude_sidechain: bool,
) -> Result<Vec<ClaudeSession>, String> {
    // ClaudeWeb has exactly one project; sessions are derived from the export
    // itself. Re-run the scan-time enumeration (without rewriting cache) to
    // stay self-contained and avoid depending on cache staleness.
    let base = get_base_path().ok_or("Could not determine ClaudeWeb base path")?;
    let conv_file = conversations_file(&base);
    if !conv_file.is_file() {
        return Ok(Vec::new());
    }

    let data = fs::read_to_string(&conv_file)
        .map_err(|e| format!("Failed to read conversations.json: {e}"))?;
    let conversations = serde_json::from_str::<Vec<Value>>(&data)
        .map_err(|e| format!("Failed to parse conversations.json: {e}"))?;

    let mut sessions = Vec::with_capacity(conversations.len());
    for conv in &conversations {
        let conv_uuid = match conv.get("uuid").and_then(Value::as_str) {
            Some(u) => u.to_string(),
            None => continue,
        };
        if !is_safe_storage_id(&conv_uuid) {
            continue;
        }
        sessions.push(build_session_from_conversation(conv, &conv_uuid));
    }
    Ok(sessions)
}

// ============================================================================
// Load messages
// ============================================================================

/// Load messages for a `ClaudeWeb` session addressed as `claudeweb://<conv_uuid>`.
///
/// Reads the pre-split cache file written during `scan_projects`. If the cache
/// is missing or stale (e.g. scan never ran this boot), it falls back to
/// rebuilding from the export so a session is never unopenable.
pub fn load_messages(session_path: &str) -> Result<Vec<ClaudeMessage>, String> {
    let conv_uuid = strip_scheme(session_path)?;
    if !is_safe_storage_id(conv_uuid) {
        return Err(format!("Invalid ClaudeWeb session id: {conv_uuid}"));
    }

    let base = get_base_path().ok_or("Could not determine ClaudeWeb base path")?;
    let cache_file = cache_dir(&base).join(format!("{conv_uuid}.jsonl"));

    if cache_file.is_file() {
        return read_cache_messages(&cache_file);
    }

    // Fallback: rebuild from the export when cache is absent/stale.
    rebuild_single_session(&base, conv_uuid)
}

// ============================================================================
// Search
// ============================================================================

/// Search across all `ClaudeWeb` conversations via the pre-split cache files.
pub fn search(query: &str, limit: usize) -> Result<Vec<ClaudeMessage>, String> {
    let base = get_base_path().ok_or("Could not determine ClaudeWeb base path")?;
    let cache = cache_dir(&base);
    if !cache.is_dir() {
        return Ok(Vec::new());
    }

    let query_lower = query.to_lowercase();
    let mut results = Vec::new();

    for entry in fs::read_dir(&cache).map_err(|e| format!("Failed to read cache dir: {e}"))? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        // Reject symlinks in the cache dir (defense in depth).
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let path = entry.path();
        if !is_cache_file(&path) {
            continue;
        }

        let messages = match read_cache_messages(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        for mut msg in messages {
            if search_message(&msg, &query_lower) {
                msg.project_name = Some("Claude.ai".to_string());
                results.push(msg);
                if results.len() >= limit {
                    return Ok(results);
                }
            }
        }
    }

    Ok(results)
}

// ============================================================================
// Cache writing / reading
// ============================================================================

struct SessionBuildMeta {
    first_time: String,
    last_time: String,
    has_tool_use: bool,
}

/// Convert a conversation's `chat_messages` into `ClaudeMessage`s and write
/// them (one JSON per line) to `<cache>/<conv_uuid>.jsonl` atomically.
/// Returns aggregate metadata used to populate the `ClaudeSession`.
fn write_session_cache(
    cache: &Path,
    conv_uuid: &str,
    chat_messages: Option<&Vec<Value>>,
) -> Option<SessionBuildMeta> {
    let messages = match chat_messages {
        Some(arr) if !arr.is_empty() => arr,
        _ => {
            // Empty session: remove any stale cache so load_messages sees none.
            let _ = fs::remove_file(cache.join(format!("{conv_uuid}.jsonl")));
            return None;
        }
    };

    let converted = convert_chat_messages(conv_uuid, messages);
    let jsonl = serialized_jsonl(&converted);

    // Atomic write: temp file in the same dir, then rename.
    if let Err(e) = atomic_write_jsonl(cache, conv_uuid, &jsonl) {
        log::warn!("ClaudeWeb: failed to write cache for {conv_uuid}: {e}");
    }

    let first_time = converted
        .first()
        .map(|m| m.timestamp.clone())
        .unwrap_or_default();
    let last_time = converted
        .last()
        .map(|m| m.timestamp.clone())
        .unwrap_or_default();
    let has_tool_use = converted.iter().any(message_has_tool_use);

    Some(SessionBuildMeta {
        first_time,
        last_time,
        has_tool_use,
    })
}

/// Write `<cache>/<conv_uuid>.jsonl` atomically via a sibling temp file.
fn atomic_write_jsonl(cache: &Path, conv_uuid: &str, jsonl: &str) -> Result<(), String> {
    let target = cache.join(format!("{conv_uuid}.jsonl"));
    let tmp = cache.join(format!("{conv_uuid}.jsonl.tmp"));

    fs::write(&tmp, jsonl).map_err(|e| format!("write tmp failed: {e}"))?;

    // Windows: rename over an existing target fails, so remove first.
    let _ = fs::remove_file(&target);
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("rename failed: {e}")
    })
}

/// Read a pre-split cache file back into `ClaudeMessage`s.
fn read_cache_messages(path: &Path) -> Result<Vec<ClaudeMessage>, String> {
    let data = fs::read_to_string(path).map_err(|e| format!("Failed to read cache file: {e}"))?;
    let mut messages = Vec::new();
    for line in data.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<ClaudeMessage>(line) {
            Ok(m) => messages.push(m),
            Err(e) => log::warn!("ClaudeWeb: skipping malformed cache line: {e}"),
        }
    }
    Ok(messages)
}

/// Rebuild a single conversation's messages directly from the export when the
/// cache is unavailable. Keeps sessions openable even before a scan writes cache.
fn rebuild_single_session(base: &str, conv_uuid: &str) -> Result<Vec<ClaudeMessage>, String> {
    let conv_file = conversations_file(base);
    if !conv_file.is_file() {
        return Ok(Vec::new());
    }
    let data = fs::read_to_string(&conv_file)
        .map_err(|e| format!("Failed to read conversations.json: {e}"))?;
    let conversations = serde_json::from_str::<Vec<Value>>(&data)
        .map_err(|e| format!("Failed to parse conversations.json: {e}"))?;

    for conv in &conversations {
        if conv.get("uuid").and_then(Value::as_str) != Some(conv_uuid) {
            continue;
        }
        let chat_messages = conv.get("chat_messages").and_then(Value::as_array);
        return Ok(match chat_messages {
            Some(arr) => convert_chat_messages(conv_uuid, arr),
            None => Vec::new(),
        });
    }
    Ok(Vec::new())
}

// ============================================================================
// Message conversion
// ============================================================================

/// Convert a conversation's `chat_messages` array into `ClaudeMessage`s with
/// synthetic unique uuids and a linear parent chain.
fn convert_chat_messages(conv_uuid: &str, messages: &[Value]) -> Vec<ClaudeMessage> {
    let mut result = Vec::with_capacity(messages.len());
    let mut prev_uuid: Option<String> = None;

    for (idx, msg) in messages.iter().enumerate() {
        let uuid = format!("claudeweb-{conv_uuid}-{idx}");
        let timestamp = msg
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let sender = msg.get("sender").and_then(Value::as_str).unwrap_or("");
        let (message_type, role) = match sender {
            "human" => ("user", Some("user")),
            "assistant" => ("assistant", Some("assistant")),
            _ => ("system", None),
        };

        // Claude.ai stores content blocks (thinking/text/tool_use/tool_result)
        // directly on `content`. Pass them through, dropping `token_budget`
        // blocks which have no renderer (262 blocks in the snapshot; dropping
        // them does not affect readability).
        let content = convert_content(msg.get("content"));

        let mut claude_msg = build_provider_message(
            "claudeweb",
            uuid.clone(),
            conv_uuid,
            timestamp,
            message_type,
            role,
            content,
            None,
        );
        claude_msg.parent_uuid.clone_from(&prev_uuid);
        prev_uuid = Some(uuid);
        result.push(claude_msg);
    }

    result
}

/// Convert the raw Claude.ai `content` field into a `serde_json::Value`
/// content array, filtering out unrenderable block types (e.g. `token_budget`).
fn convert_content(content: Option<&Value>) -> Option<Value> {
    let arr = content?.as_array()?;
    let mut blocks = Vec::with_capacity(arr.len());
    for block in arr {
        let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
        // token_budget is a Claude.ai accounting block with no renderer.
        if block_type == "token_budget" {
            continue;
        }
        blocks.push(block.clone());
    }
    if blocks.is_empty() {
        None
    } else {
        Some(Value::Array(blocks))
    }
}

/// Build a `ClaudeSession` from a single conversation record (used by
/// `load_sessions`, which does not rewrite cache).
fn build_session_from_conversation(conv: &Value, conv_uuid: &str) -> ClaudeSession {
    let chat_messages = conv.get("chat_messages").and_then(Value::as_array);
    let message_count = chat_messages.map(Vec::len).unwrap_or(0);

    let created_at = conv
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let updated_at = conv
        .get("updated_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let (first_time, last_time, has_tool_use) = match chat_messages {
        Some(arr) if !arr.is_empty() => {
            let first = arr
                .first()
                .and_then(|m| m.get("created_at"))
                .and_then(Value::as_str)
                .unwrap_or(&created_at)
                .to_string();
            let last = arr
                .last()
                .and_then(|m| m.get("created_at"))
                .and_then(Value::as_str)
                .unwrap_or(&updated_at)
                .to_string();
            let has_tool_use = arr.iter().any(message_value_has_tool_use);
            (first, last, has_tool_use)
        }
        _ => (created_at.clone(), updated_at.clone(), false),
    };

    let last_modified = if last_time.is_empty() {
        updated_at.clone()
    } else {
        last_time.clone()
    };

    let name = conv
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let raw_summary = conv
        .get("summary")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    // Short title for both fields — frontend reads `summary` for the tree
    // node title and search. See `pick_short_title`.
    let title = pick_short_title(
        name.as_deref(),
        raw_summary.as_deref(),
        chat_messages,
        conv_uuid,
    );

    ClaudeSession {
        session_id: conv_uuid.to_string(),
        actual_session_id: conv_uuid.to_string(),
        file_path: format!("{SCHEME}{conv_uuid}"),
        project_name: title.clone(),
        message_count,
        first_message_time: first_time,
        last_message_time: last_time,
        last_modified,
        has_tool_use,
        has_errors: false,
        summary: Some(title),
        is_renamed: false,
        provider: Some("claudeweb".to_string()),
        storage_type: Some("json".to_string()),
        entrypoint: None,
    }
}

// ============================================================================
// Helpers
// ============================================================================

/// Strip the `claudeweb://` scheme prefix from a session path.
fn strip_scheme(session_path: &str) -> Result<&str, String> {
    session_path
        .strip_prefix(SCHEME)
        .ok_or_else(|| format!("Invalid ClaudeWeb session path: {session_path}"))
}

/// Validate that a conversation id is safe to use as a cache filename.
/// `^[A-Za-z0-9_-]+$` rejects path separators, `..`, and empty strings.
fn is_safe_storage_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Truncate a uuid to a short display id for unnamed conversations.
fn short_id(uuid: &str) -> String {
    let len = uuid.len().min(8);
    uuid[..len].to_string()
}

/// Serialize converted messages into newline-delimited JSON for the cache.
fn serialized_jsonl(messages: &[ClaudeMessage]) -> String {
    let mut out = String::with_capacity(messages.len() * 256);
    for msg in messages {
        match serde_json::to_string(msg) {
            Ok(line) => {
                out.push_str(&line);
                out.push('\n');
            }
            Err(e) => log::warn!("ClaudeWeb: failed to serialize message: {e}"),
        }
    }
    out
}

/// A cache file is `<name>.jsonl` where `<name>` is a conversation uuid.
fn is_cache_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
        && path
            .file_stem()
            .and_then(|n| n.to_str())
            .is_some_and(|stem| {
                // Accept our own synthetic prefix or a raw uuid stem.
                stem.strip_prefix("claudeweb-").unwrap_or(stem).is_empty()
                    || is_safe_storage_id(stem)
            })
}

/// Whether a converted `ClaudeMessage` contains any `tool_use` block.
fn message_has_tool_use(msg: &ClaudeMessage) -> bool {
    message_value_has_tool_use_ref(msg.content.as_ref())
}

/// Whether a raw Claude.ai `chat_message` contains a `tool_use` block.
fn message_value_has_tool_use(msg: &Value) -> bool {
    let content = msg.get("content");
    match content {
        Some(Value::Array(arr)) => arr
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_use")),
        _ => false,
    }
}

// ============================================================================
// Display-name helpers
// ============================================================================

/// Maximum length for a display name derived from `summary` or user text.
const DISPLAY_NAME_MAX_LEN: usize = 80;

/// Extract a short display name from a long `summary` field.
///
/// Claude.ai's `summary` is multi-paragraph markdown (e.g. "Conversation
/// overview** This was a deep, multi-session..."), not a short title. This
/// function takes the first line, strips inline markdown bold/italic markers,
/// and truncates to [`DISPLAY_NAME_MAX_LEN`].
fn summary_first_line(summary: &str) -> Option<String> {
    let first_line = summary.lines().next()?.trim();
    if first_line.is_empty() {
        return None;
    }
    // Strip inline markdown bold (**) and italic (* or _) markers anywhere.
    let cleaned: String = first_line
        .chars()
        .filter(|&c| c != '*' && c != '_')
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() {
        return None;
    }
    Some(truncate_display_name(&cleaned))
}

/// Truncate text to [`DISPLAY_NAME_MAX_LEN`], appending "…" if truncated.
fn truncate_display_name(text: &str) -> String {
    if text.len() <= DISPLAY_NAME_MAX_LEN {
        text.to_string()
    } else {
        // Find a word boundary near the limit to avoid mid-word cuts.
        let mut end = DISPLAY_NAME_MAX_LEN;
        while end > DISPLAY_NAME_MAX_LEN.saturating_sub(20) && !text.is_char_boundary(end) {
            end -= 1;
        }
        // Try to break at a space near the limit.
        if let Some(space_pos) = text[..end].rfind(' ') {
            if end - space_pos < 20 {
                end = space_pos;
            }
        }
        format!("{}…", &text[..end])
    }
}

/// Pick a short, distinguishable title for a conversation.
///
/// Used for both `project_name` and `summary` fields — the frontend tree node
/// title and search filter read `summary` (not `project_name`), so the short
/// title must live in `summary`. Claude.ai's `summary` field itself is a
/// multi-paragraph AI-generated overview whose first line is often a generic
/// "Conversation overview" prefix shared across many sessions, so it is the
/// weakest fallback; the first human message is a stronger signal of what the
/// session was actually about.
///
/// Priority: `name` (user-set) > `first_human_text` > `summary_first_line` >
/// `short_id(uuid)`.
fn pick_short_title(
    name: Option<&str>,
    summary: Option<&str>,
    chat_messages: Option<&Vec<Value>>,
    conv_uuid: &str,
) -> String {
    name.map(String::from)
        .or_else(|| chat_messages.and_then(|arr| first_human_text(arr)))
        .or_else(|| summary.and_then(summary_first_line))
        .unwrap_or_else(|| short_id(conv_uuid))
}

/// Extract the first human message's text from `chat_messages` for use as a
/// display-name fallback. Skips empty messages and tool-result-only messages.
fn first_human_text(chat_messages: &[Value]) -> Option<String> {
    for msg in chat_messages {
        if msg.get("sender").and_then(Value::as_str) != Some("human") {
            continue;
        }
        // Try `text` field first (simple string content).
        if let Some(text) = msg.get("text").and_then(Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return Some(truncate_display_name(trimmed));
            }
        }
        // Try `content` array — look for a `text` block.
        if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) != Some("text") {
                    continue;
                }
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        return Some(truncate_display_name(trimmed));
                    }
                }
            }
        }
    }
    None
}

fn message_value_has_tool_use_ref(content: Option<&Value>) -> bool {
    match content {
        Some(Value::Array(arr)) => arr
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_use")),
        _ => false,
    }
}

/// Case-insensitive search across a converted message (content + fields).
fn search_message(msg: &ClaudeMessage, query_lower: &str) -> bool {
    if let Some(ref content) = msg.content {
        if search_json_value_case_insensitive(content, query_lower) {
            return true;
        }
    }
    msg.project_name
        .as_deref()
        .is_some_and(|s| s.to_lowercase().contains(query_lower))
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn is_safe_storage_id_rejects_traversal() {
        assert!(is_safe_storage_id("ce188bc6-abcd-1234"));
        assert!(is_safe_storage_id("claudeweb-conv-0"));
        assert!(!is_safe_storage_id(""));
        assert!(!is_safe_storage_id("../etc"));
        assert!(!is_safe_storage_id("a/b"));
        assert!(!is_safe_storage_id(".."));
    }

    #[test]
    fn strip_scheme_strips_prefix() {
        assert_eq!(strip_scheme("claudeweb://abc-123").unwrap(), "abc-123");
        assert!(strip_scheme("gemini://abc").is_err());
        assert!(strip_scheme("abc").is_err());
    }

    #[test]
    fn convert_content_filters_token_budget() {
        let content = json!([
            { "type": "text", "text": "hi" },
            { "type": "token_budget", "tokens": 100 },
            { "type": "thinking", "thinking": "hmm" }
        ]);
        let result = convert_content(Some(&content)).unwrap();
        let arr = result.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["type"], "text");
        assert_eq!(arr[1]["type"], "thinking");
    }

    #[test]
    fn convert_content_none_for_empty_or_missing() {
        assert!(convert_content(None).is_none());
        let empty = json!([]);
        assert!(convert_content(Some(&empty)).is_none());
        // All-token_budget input → filtered to empty → None.
        let only_budget = json!([{ "type": "token_budget" }]);
        assert!(convert_content(Some(&only_budget)).is_none());
    }

    #[test]
    fn convert_chat_messages_assigns_unique_uuids_and_linear_parent() {
        let conv_uuid = "conv-xyz";
        let messages = json!([
            { "uuid": "shared", "sender": "human", "created_at": "2026-01-01T00:00:00Z",
              "content": [{ "type": "text", "text": "hello" }] },
            { "uuid": "shared", "sender": "assistant", "created_at": "2026-01-01T00:00:01Z",
              "content": [{ "type": "text", "text": "hi back" }] }
        ]);
        let arr = messages.as_array().unwrap();
        let converted = convert_chat_messages(conv_uuid, arr);

        assert_eq!(converted.len(), 2);
        // Synthetic uuids are unique even though source uuids collide.
        assert_ne!(converted[0].uuid, converted[1].uuid);
        assert_eq!(converted[0].uuid, "claudeweb-conv-xyz-0");
        assert_eq!(converted[1].uuid, "claudeweb-conv-xyz-1");
        // First message has no parent; second links to first.
        assert_eq!(converted[0].parent_uuid, None);
        assert_eq!(
            converted[1].parent_uuid.as_deref(),
            Some("claudeweb-conv-xyz-0")
        );
        // Roles mapped from sender.
        assert_eq!(converted[0].message_type, "user");
        assert_eq!(converted[0].role.as_deref(), Some("user"));
        assert_eq!(converted[1].message_type, "assistant");
        assert_eq!(converted[1].role.as_deref(), Some("assistant"));
        // session_id is the conversation uuid, not the synthetic message uuid.
        assert_eq!(converted[0].session_id, "conv-xyz");
    }

    #[test]
    fn convert_chat_messages_detects_tool_use() {
        let messages = json!([
            { "sender": "human", "created_at": "2026-01-01T00:00:00Z",
              "content": [{ "type": "text", "text": "q" }] },
            { "sender": "assistant", "created_at": "2026-01-01T00:00:01Z",
              "content": [{ "type": "tool_use", "id": "t1", "name": "bash_tool", "input": {} }] }
        ]);
        let arr = messages.as_array().unwrap();
        let converted = convert_chat_messages("c", arr);
        assert!(message_has_tool_use(&converted[1]));
        assert!(!message_has_tool_use(&converted[0]));
    }

    #[test]
    fn build_session_from_conversation_uses_name_then_summary_then_id() {
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "name": "My Chat",
            "summary": "about things",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T01:00:00Z",
            "chat_messages": []
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "My Chat");
        assert_eq!(s.file_path, "claudeweb://abc12345-aaaa");
        assert_eq!(s.message_count, 0);
        assert_eq!(s.first_message_time, "2026-01-01T00:00:00Z");
    }

    #[test]
    fn build_session_falls_back_to_summary_when_name_missing() {
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "summary": "only summary",
            "created_at": "",
            "updated_at": "",
            "chat_messages": []
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "only summary");
        // summary field mirrors project_name — frontend reads summary for the
        // tree node title, so the short title must live there too.
        assert_eq!(s.summary.as_deref(), Some("only summary"));
    }

    #[test]
    fn build_session_truncates_long_summary_to_first_line() {
        // Claude.ai's `summary` is multi-paragraph markdown, not a short title.
        // Both project_name and summary should use only the first line, stripped
        // of markdown, since the frontend tree title reads `summary`.
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "summary": "Conversation overview** This was a deep, multi-session technical conversation about optimizing a Claude Code harness\n\nSecond paragraph that should not appear.",
            "chat_messages": []
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        // First line, inline markdown stripped, truncated to 80 chars + …
        assert!(s
            .project_name
            .starts_with("Conversation overview This was a deep"));
        assert!(!s.project_name.contains("Second paragraph"));
        assert!(!s.project_name.contains('*'));
        // summary field mirrors project_name (short title), not the full overview.
        assert_eq!(s.summary.as_deref(), Some(s.project_name.as_str()));
        assert!(!s.summary.as_deref().unwrap().contains("Second paragraph"));
    }

    #[test]
    fn build_session_prefers_first_human_text_over_summary() {
        // New priority: name > first_human_text > summary_first_line.
        // When both a summary and a human message exist, the human message wins
        // because Claude.ai's summary first line is often a generic
        // "Conversation overview" prefix shared across many sessions.
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "summary": "Conversation overview of some topic",
            "chat_messages": [
                { "sender": "human", "created_at": "2026-01-01T00:00:00Z",
                  "content": [{ "type": "text", "text": "Help me debug this Rust code" }] }
            ]
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "Help me debug this Rust code");
        assert_eq!(s.summary.as_deref(), Some("Help me debug this Rust code"));
    }

    #[test]
    fn build_session_falls_back_to_first_human_text() {
        // No name, no summary — use first human message text.
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "chat_messages": [
                { "sender": "human", "created_at": "2026-01-01T00:00:00Z",
                  "content": [{ "type": "text", "text": "Help me debug this Rust code" }] },
                { "sender": "assistant", "created_at": "2026-01-01T00:01:00Z",
                  "content": [{ "type": "text", "text": "Sure" }] }
            ]
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "Help me debug this Rust code");
        assert_eq!(s.summary.as_deref(), Some("Help me debug this Rust code"));
    }

    #[test]
    fn build_session_falls_back_to_short_id_when_all_missing() {
        // No name, no summary, no human messages with text.
        let conv = json!({
            "uuid": "abc12345-aaaa",
            "chat_messages": [
                { "sender": "assistant", "created_at": "2026-01-01T00:00:00Z", "content": [] }
            ]
        });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "abc12345");
    }

    #[test]
    fn summary_first_line_strips_markdown_and_truncates() {
        // Leading "**Conversation overview**" bold marker is stripped.
        let s = "**Conversation overview** This was a deep session";
        let result = summary_first_line(s).unwrap();
        assert!(result.starts_with("Conversation overview"));
        assert!(!result.starts_with("**"));
    }

    #[test]
    fn summary_first_line_returns_none_for_empty() {
        assert!(summary_first_line("").is_none());
        assert!(summary_first_line("   \n\n  ").is_none());
    }

    #[test]
    fn truncate_display_name_respects_boundary() {
        let long = "a".repeat(100);
        let t = truncate_display_name(&long);
        // 80 ASCII bytes + "…" (3 UTF-8 bytes) = 83 bytes.
        assert!(t.len() <= 83);
        assert!(t.ends_with('…'));
        let short = "short text";
        assert_eq!(truncate_display_name(short), "short text");
    }

    #[test]
    fn build_session_falls_back_to_short_id_when_both_missing() {
        let conv = json!({ "uuid": "abc12345-aaaa", "chat_messages": [] });
        let s = build_session_from_conversation(&conv, "abc12345-aaaa");
        assert_eq!(s.project_name, "abc12345");
    }

    #[test]
    fn build_session_computes_times_from_messages() {
        let conv = json!({
            "uuid": "c1",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T02:00:00Z",
            "chat_messages": [
                { "created_at": "2026-01-01T00:10:00Z", "sender": "human", "content": [] },
                { "created_at": "2026-01-01T00:20:00Z", "sender": "assistant", "content": [] }
            ]
        });
        let s = build_session_from_conversation(&conv, "c1");
        assert_eq!(s.first_message_time, "2026-01-01T00:10:00Z");
        assert_eq!(s.last_message_time, "2026-01-01T00:20:00Z");
        assert_eq!(s.last_modified, "2026-01-01T00:20:00Z");
        assert_eq!(s.message_count, 2);
    }

    #[test]
    fn serialized_jsonl_roundtrips_through_read() {
        let messages = json!([
            { "sender": "human", "created_at": "2026-01-01T00:00:00Z",
              "content": [{ "type": "text", "text": "hi" }] }
        ]);
        let converted = convert_chat_messages("c", messages.as_array().unwrap());
        let jsonl = serialized_jsonl(&converted);

        let tmp = tempfile_cache_path();
        std::fs::create_dir_all(tmp.parent().unwrap()).unwrap();
        std::fs::write(&tmp, &jsonl).unwrap();
        let read_back = read_cache_messages(&tmp).unwrap();
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(read_back.len(), 1);
        assert_eq!(read_back[0].uuid, "claudeweb-c-0");
        assert_eq!(read_back[0].message_type, "user");
    }

    /// Unique temp path under the OS temp dir for round-trip tests.
    fn tempfile_cache_path() -> PathBuf {
        // Use a fixed test filename (no Date/random needed; tests run single-threaded
        // for stats which sets HOME, but these tests don't touch HOME).
        std::env::temp_dir().join("claudeweb_test_roundtrip.jsonl")
    }

    #[test]
    fn unknown_sender_becomes_system() {
        let messages = json!([
            { "sender": "system", "created_at": "2026-01-01T00:00:00Z",
              "content": [{ "type": "text", "text": "sys" }] }
        ]);
        let converted = convert_chat_messages("c", messages.as_array().unwrap());
        assert_eq!(converted[0].message_type, "system");
        assert_eq!(converted[0].role, None);
    }
}
