use super::ProviderInfo;
use crate::models::{ClaudeMessage, ClaudeProject, ClaudeSession, TokenUsage};
use crate::utils::{is_safe_storage_id, search_json_value_case_insensitive};
use base64::Engine;
use chrono::DateTime;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Convert epoch milliseconds to RFC 3339 string
fn epoch_ms_to_rfc3339(ms: u64) -> String {
    #[allow(clippy::cast_possible_wrap)]
    let secs = (ms / 1000) as i64;
    let nsecs = ((ms % 1000) * 1_000_000) as u32;
    match DateTime::from_timestamp(secs, nsecs) {
        Some(dt) => dt.to_rfc3339(),
        None => String::new(),
    }
}

/// Sum two `Option<u32>` values, treating None as absent (not zero)
fn sum_opt(a: Option<u32>, b: Option<u32>) -> Option<u32> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.saturating_add(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

/// Check that a path is a real directory (not a symlink).
#[allow(dead_code)]
fn is_non_symlink_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_dir() && !m.file_type().is_symlink())
        .unwrap_or(false)
}

/// Escape `%`, `_`, and `\` for use in a `SQLite` LIKE pattern with `ESCAPE '\'`.
fn escape_like_pattern(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Extract display name from a `ZCode` `project_id`.
/// `proj_c-users-ruskin-desktop-26-sitevision` -> `sitevision`
fn extract_project_name(project_id: &str) -> String {
    let stripped = project_id.strip_prefix("proj_").unwrap_or(project_id);
    // Replace hyphens with separators, take the last segment as the directory name.
    // ZCode encodes paths like `proj_C-users-ruskin-desktop-26-sitevision`
    // where hyphens represent path separators.
    let segments: Vec<&str> = stripped.split('-').collect();
    segments.last().map_or_else(
        || stripped.to_string(),
        |last| {
            if last.is_empty() {
                stripped.to_string()
            } else {
                (*last).to_string()
            }
        },
    )
}

/// Reconstruct an actual filesystem path from a `ZCode` `project_id`.
/// `proj_c-users-ruskin-desktop-26-sitevision` -> `C:\Users\Ruskin\desktop\26\sitevision`
fn extract_actual_path(project_id: &str) -> String {
    let stripped = project_id.strip_prefix("proj_").unwrap_or(project_id);
    let segments: Vec<&str> = stripped.split('-').collect();
    if segments.is_empty() {
        return String::new();
    }

    // First segment is the drive letter on Windows (e.g. "c") or root on Unix
    let first = segments[0];
    let rest = &segments[1..];

    let is_drive_letter = first.len() == 1
        && first
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic());

    if rest.is_empty() {
        // Single segment — could be a Unix root like "Users" or a drive letter
        if is_drive_letter {
            return format!("{}:", first.to_uppercase());
        }
        return format!("/{first}");
    }

    // Check if first segment looks like a Windows drive letter
    if is_drive_letter {
        let drive = first.to_uppercase();
        let path_rest: Vec<&str> = rest.to_vec();
        return format!("{}:\\{}", drive, path_rest.join("\\"));
    }

    // Unix-style path
    format!("/{}", rest.join("/"))
}

/// Deterministic hash of a directory path for disambiguating multi-directory
/// [`project_ids`]. Uses FNV-1a (same as [`OpenCode`]'s [`stable_directory_hash`]).
fn stable_directory_hash(directory: &str) -> String {
    let normalized = directory.trim().replace('\\', "/");
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in normalized.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Parse virtual URI `zcode://{project_id}[-dir-{hash}]` -> (`project_id`, `Option<directory_hash>`)
///
/// When a [`project_id`] has multiple directories, the virtual path includes a
/// `-dir-{16-hex-char}` suffix (e.g. `zcode://proj_xxx-dir-0a1b2c3d4e5f6a7b`).
/// This function strips that suffix and returns the hash separately so that
/// `load_sessions` can filter by directory.
fn parse_project_path(project_path: &str) -> Result<(String, Option<String>), String> {
    let project_id = project_path
        .strip_prefix("zcode://")
        .ok_or_else(|| format!("Invalid ZCode project path: {project_path}"))?;

    if !project_id.starts_with("proj_") {
        return Err(format!(
            "Invalid ZCode project_id (must start with proj_): {project_path}"
        ));
    }

    // Check for `-dir-{16-hex}` suffix (multi-directory disambiguation)
    let dir_marker = "-dir-";
    let (real_id, dir_hash) = if let Some(marker_pos) = project_id.rfind(dir_marker) {
        let potential_hash = &project_id[marker_pos + dir_marker.len()..];
        // Validate: 16 hex chars and the part before marker starts with proj_
        if potential_hash.len() == 16 && potential_hash.chars().all(|c| c.is_ascii_hexdigit()) {
            let before = &project_id[..marker_pos];
            if before.starts_with("proj_") {
                (before.to_string(), Some(potential_hash.to_string()))
            } else {
                (project_id.to_string(), None)
            }
        } else {
            (project_id.to_string(), None)
        }
    } else {
        (project_id.to_string(), None)
    };

    if !is_safe_storage_id(&real_id) {
        return Err(format!("Invalid ZCode project path: {project_path}"));
    }
    Ok((real_id, dir_hash))
}

/// Parse virtual URI `zcode://{project_id}[-dir-{hash}]/{session_id}` -> (`project_id`, `Option<directory_hash>`, `session_id`)
fn parse_session_path(session_path: &str) -> Result<(String, Option<String>, String), String> {
    let path_part = session_path
        .strip_prefix("zcode://")
        .ok_or_else(|| format!("Invalid ZCode session path: {session_path}"))?;
    let parts: Vec<&str> = path_part.splitn(2, '/').collect();
    if parts.len() < 2 {
        return Err(format!("Invalid ZCode session path: {session_path}"));
    }
    let raw_project_id = parts[0];
    let session_id = parts[1];

    if !raw_project_id.starts_with("proj_") {
        return Err(format!(
            "Invalid ZCode project_id (must start with proj_): {raw_project_id}"
        ));
    }

    // Strip `-dir-{16-hex}` suffix if present
    let dir_marker = "-dir-";
    let (project_id, dir_hash) = if let Some(marker_pos) = raw_project_id.rfind(dir_marker) {
        let potential_hash = &raw_project_id[marker_pos + dir_marker.len()..];
        if potential_hash.len() == 16 && potential_hash.chars().all(|c| c.is_ascii_hexdigit()) {
            let before = &raw_project_id[..marker_pos];
            if before.starts_with("proj_") {
                (before.to_string(), Some(potential_hash.to_string()))
            } else {
                (raw_project_id.to_string(), None)
            }
        } else {
            (raw_project_id.to_string(), None)
        }
    } else {
        (raw_project_id.to_string(), None)
    };

    if !is_safe_storage_id(&project_id) {
        return Err(format!("Invalid ZCode project_id: {project_id}"));
    }
    if !session_id.starts_with("sess_") {
        return Err(format!(
            "Invalid ZCode session_id (must start with sess_): {session_id}"
        ));
    }
    if !is_safe_storage_id(session_id) {
        return Err(format!("Invalid ZCode session_id: {session_id}"));
    }
    Ok((project_id, dir_hash, session_id.to_string()))
}

// ============================================================================
// SQLite helpers
// ============================================================================

/// Open the `ZCode` `SQLite` database in read-only mode.
fn open_db(base_path: &str) -> Option<Connection> {
    let db_path = Path::new(base_path).join("db").join("db.sqlite");
    let meta = fs::symlink_metadata(&db_path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(&db_path, flags).ok()?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).ok()?;
    Some(conn)
}

/// Check that both `session` and `message` tables exist in the database.
fn tables_exist(conn: &Connection) -> bool {
    for table_name in &["session", "message"] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                [table_name],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if count == 0 {
            return false;
        }
    }
    true
}

// ============================================================================
// Artifact resolution
// ============================================================================

/// Resolve `<persisted-output>` content by reading the referenced artifact file.
///
/// Format: `<persisted-output>\n...Full output saved to: C:\Users\Ruskin\.zcode\cli\artifacts\<session_id>\<filename>.json\n\nPreview...`
fn resolve_persisted_output(output: &str, base_path: &str) -> String {
    // Extract the file path after "Full output saved to: "
    let saved_marker = "Full output saved to: ";
    let Some(marker_pos) = output.find(saved_marker) else {
        return output.to_string();
    };

    let path_start = marker_pos + saved_marker.len();
    let rest = &output[path_start..];

    // The path ends at the next newline
    let file_path_str = match rest.find('\n') {
        Some(pos) => rest[..pos].trim(),
        None => rest.trim(),
    };

    if file_path_str.is_empty() {
        return output.to_string();
    }

    // Security: verify the path is under the artifacts root
    let artifacts_root = PathBuf::from(base_path).join("artifacts");
    let file_path = Path::new(file_path_str);

    // Canonicalize and verify containment first
    let canonical_file = match fs::canonicalize(file_path) {
        Ok(cf) => cf,
        Err(_) => return extract_preview_from_persisted(output),
    };
    let canonical_root = match fs::canonicalize(&artifacts_root) {
        Ok(cr) => cr,
        Err(_) => return extract_preview_from_persisted(output),
    };
    if !canonical_file.starts_with(&canonical_root) {
        return extract_preview_from_persisted(output);
    }

    // Extract session_id from the relative path for is_safe_storage_id check
    // Expected: artifacts/<session_id>/<filename>.json
    if let Ok(rel) = canonical_file.strip_prefix(&canonical_root) {
        let components: Vec<&std::ffi::OsStr> = rel
            .components()
            .map(std::path::Component::as_os_str)
            .collect();
        if components.len() >= 2 {
            if let Some(session_os) = components.first() {
                if let Some(session_str) = session_os.to_str() {
                    if !is_safe_storage_id(session_str) {
                        return extract_preview_from_persisted(output);
                    }
                }
            }
        }
    }

    // Read the artifact file
    match fs::read_to_string(file_path) {
        Ok(content) => content,
        Err(_) => extract_preview_from_persisted(output),
    }
}

/// Extract preview text from a `<persisted-output>` block when file reading fails.
fn extract_preview_from_persisted(output: &str) -> String {
    // Try to find preview content after the file path line
    let preview_marker = "\n\n";
    if let Some(pos) = output.find(preview_marker) {
        let preview = &output[pos + preview_marker.len()..];
        let trimmed = preview.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    output.to_string()
}

/// Resolve `zcode-artifact://<session_id>/<filename>` URI by reading the artifact file.
fn resolve_zcode_artifact_uri(url: &str, base_path: &str) -> String {
    let Some(rest) = url.strip_prefix("zcode-artifact://") else {
        return url.to_string();
    };

    let parts: Vec<&str> = rest.splitn(2, '/').collect();
    if parts.len() < 2 {
        return url.to_string();
    }

    let session_id = parts[0];
    let filename = parts[1];

    if !is_safe_storage_id(session_id) {
        return url.to_string();
    }

    let artifacts_root = PathBuf::from(base_path).join("artifacts");
    let file_path = artifacts_root.join(session_id).join(filename);

    // Canonicalize and verify containment
    if let Ok(canonical_file) = fs::canonicalize(&file_path) {
        if let Ok(canonical_root) = fs::canonicalize(&artifacts_root) {
            if !canonical_file.starts_with(&canonical_root) {
                return url.to_string();
            }
        } else {
            return url.to_string();
        }
    } else {
        return url.to_string();
    }

    match fs::read_to_string(&file_path) {
        Ok(content) => content,
        Err(_) => url.to_string(),
    }
}

// ============================================================================
// Part processing
// ============================================================================

/// Process `ZCode` message parts into content items, usage, and cost.
fn process_parts(
    parts: &[Value],
    base_path: &str,
) -> (Option<Value>, Option<TokenUsage>, Option<f64>) {
    let mut content_items: Vec<Value> = Vec::new();
    let mut usage: Option<TokenUsage> = None;
    let mut cost_usd: Option<f64> = None;

    for part in parts {
        let part_type = part.get("type").and_then(|t| t.as_str()).unwrap_or("");

        match part_type {
            "text" => {
                let text = part.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    content_items.push(serde_json::json!({
                        "type": "text",
                        "text": text
                    }));
                }
            }
            "reasoning" => {
                let text = part.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    content_items.push(serde_json::json!({
                        "type": "thinking",
                        "thinking": text
                    }));
                }
            }
            "tool" => {
                let tool_name = part
                    .get("tool")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let tool_id = part
                    .get("callID")
                    .or_else(|| part.get("id"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let input = part
                    .get("state")
                    .and_then(|s| s.get("input"))
                    .cloned()
                    .unwrap_or(Value::Object(serde_json::Map::default()));

                content_items.push(serde_json::json!({
                    "type": "tool_use",
                    "id": tool_id,
                    "name": tool_name,
                    "input": input
                }));

                let status = part
                    .get("state")
                    .and_then(|s| s.get("status"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");

                let mut output = part
                    .get("state")
                    .and_then(|s| s.get("output"))
                    .cloned()
                    .unwrap_or(Value::String(String::new()));

                // Resolve artifact references in output
                if let Some(output_str) = output.as_str() {
                    if output_str.contains("<persisted-output>") {
                        output = Value::String(resolve_persisted_output(output_str, base_path));
                    } else if output_str.contains("zcode-artifact://") {
                        output = Value::String(resolve_zcode_artifact_uri(output_str, base_path));
                    }
                }

                match status {
                    "completed" => {
                        content_items.push(serde_json::json!({
                            "type": "tool_result",
                            "tool_use_id": tool_id,
                            "content": output
                        }));
                    }
                    "error" | "cancelled" => {
                        let error_msg = part
                            .get("state")
                            .and_then(|s| s.get("error"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                if let Some(s) = output.as_str() {
                                    Some(s.to_string())
                                } else {
                                    Some(output.to_string())
                                }
                            })
                            .unwrap_or_else(|| format!("Tool execution failed: {status}"));
                        content_items.push(serde_json::json!({
                            "type": "tool_result",
                            "tool_use_id": tool_id,
                            "content": error_msg,
                            "is_error": true
                        }));
                    }
                    _ => {}
                }
            }
            "step-finish" => {
                let reason = part
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("completed");
                let step_cost = part.get("cost").and_then(Value::as_f64).unwrap_or(0.0);

                let (input, output_tokens, reasoning, cache_read, cache_write) =
                    if let Some(t) = part.get("tokens") {
                        let cache_obj = t.get("cache");
                        let i = t.get("input").and_then(Value::as_u64).map(|v| v as u32);
                        let o = t.get("output").and_then(Value::as_u64).map(|v| v as u32);
                        let r = t.get("reasoning").and_then(Value::as_u64).map(|v| v as u32);
                        let cw = cache_obj
                            .and_then(|c| c.get("write"))
                            .and_then(Value::as_u64)
                            .map(|v| v as u32);
                        let cr = cache_obj
                            .and_then(|c| c.get("read"))
                            .and_then(Value::as_u64)
                            .map(|v| v as u32);

                        let new_usage = TokenUsage {
                            input_tokens: i,
                            output_tokens: o,
                            cache_creation_input_tokens: cw,
                            cache_read_input_tokens: cr,
                            service_tier: None,
                        };
                        usage = match usage {
                            Some(prev) => Some(TokenUsage {
                                input_tokens: sum_opt(prev.input_tokens, new_usage.input_tokens),
                                output_tokens: sum_opt(prev.output_tokens, new_usage.output_tokens),
                                cache_creation_input_tokens: sum_opt(
                                    prev.cache_creation_input_tokens,
                                    new_usage.cache_creation_input_tokens,
                                ),
                                cache_read_input_tokens: sum_opt(
                                    prev.cache_read_input_tokens,
                                    new_usage.cache_read_input_tokens,
                                ),
                                service_tier: None,
                            }),
                            None => Some(new_usage),
                        };
                        (i, o, r, cr, cw)
                    } else {
                        (None, None, None, None, None)
                    };

                content_items.push(serde_json::json!({
                    "type": "opencode_step",
                    "reason": reason,
                    "cost": step_cost,
                    "tokens": {
                        "input": input.unwrap_or(0),
                        "output": output_tokens.unwrap_or(0),
                        "reasoning": reasoning.unwrap_or(0),
                        "cache_read": cache_read.unwrap_or(0),
                        "cache_write": cache_write.unwrap_or(0)
                    }
                }));

                if step_cost > 0.0 {
                    cost_usd = Some(cost_usd.unwrap_or(0.0) + step_cost);
                }
            }
            "compaction" => {
                let pre = part
                    .get("preCompactTokenCount")
                    .and_then(Value::as_u64)
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "?".to_string());
                let post = part
                    .get("truePostCompactTokenCount")
                    .and_then(Value::as_u64)
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "?".to_string());
                content_items.push(serde_json::json!({
                    "type": "text",
                    "text": format!("[Context compacted] {pre} \u{2192} {post} tokens")
                }));
            }
            "file" => {
                let filename = part.get("filename").and_then(|v| v.as_str()).unwrap_or("");
                let url = part.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let mime = part.get("mime").and_then(|v| v.as_str()).unwrap_or("");

                if mime.starts_with("image/") {
                    // Handle zcode-artifact:// URI or local file path
                    if url.starts_with("zcode-artifact://") {
                        let resolved = resolve_zcode_artifact_uri(url, base_path);
                        // If resolved to a local file path, read and base64-encode
                        let file_path = Path::new(&resolved);
                        if file_path.exists() {
                            if let Ok(data) = fs::read(file_path) {
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
                                content_items.push(serde_json::json!({
                                    "type": "image",
                                    "source": {
                                        "type": "base64",
                                        "media_type": mime,
                                        "data": b64
                                    }
                                }));
                            } else {
                                content_items.push(serde_json::json!({
                                    "type": "text",
                                    "text": format!("[File] {filename} ({url})")
                                }));
                            }
                        } else {
                            content_items.push(serde_json::json!({
                                "type": "image",
                                "source": {
                                    "type": "url",
                                    "url": url
                                }
                            }));
                        }
                    } else if url.starts_with("data:image/") {
                        // data: URI with base64
                        if let Some(comma_pos) = url.find(',') {
                            let b64_data = &url[comma_pos + 1..];
                            content_items.push(serde_json::json!({
                                "type": "image",
                                "source": {
                                    "type": "base64",
                                    "media_type": mime,
                                    "data": b64_data
                                }
                            }));
                        }
                    } else if !url.is_empty() {
                        content_items.push(serde_json::json!({
                            "type": "image",
                            "source": {
                                "type": "url",
                                "url": url
                            }
                        }));
                    }
                } else if !filename.is_empty() {
                    content_items.push(serde_json::json!({
                        "type": "text",
                        "text": format!("[File] {filename} ({url})")
                    }));
                }
            }
            // step-start is redundant — step-finish contains all useful data
            _ => {}
        }
    }

    let content = if content_items.is_empty() {
        None
    } else {
        Some(Value::Array(content_items))
    };

    (content, usage, cost_usd)
}

// ============================================================================
// Public API
// ============================================================================

/// Detect `ZCode` installation
pub fn detect() -> Option<ProviderInfo> {
    let base_path = get_base_path()?;
    let db_path = Path::new(&base_path).join("db").join("db.sqlite");

    if !db_path.is_file() {
        return Some(ProviderInfo {
            id: "zcode".to_string(),
            display_name: "ZCode".to_string(),
            base_path: base_path.clone(),
            is_available: false,
        });
    }

    // Check that required tables exist
    let is_available = if let Some(conn) = open_db(&base_path) {
        tables_exist(&conn)
    } else {
        false
    };

    Some(ProviderInfo {
        id: "zcode".to_string(),
        display_name: "ZCode".to_string(),
        base_path,
        is_available,
    })
}

/// Get the `ZCode` base path
pub fn get_base_path() -> Option<String> {
    // Check $ZCODE_HOME first
    if let Ok(home) = std::env::var("ZCODE_HOME") {
        let path = PathBuf::from(&home).join("cli");
        // ZCODE_HOME/cli is the base — return it without existence check
        // (detect() handles existence validation)
        return Some(path.to_string_lossy().to_string());
    }

    // Default: ~/.zcode/cli
    let home = dirs::home_dir()?;
    let zcode_path = home.join(".zcode").join("cli");
    Some(zcode_path.to_string_lossy().to_string())
}

/// Scan `ZCode` projects from the `SQLite` database
pub fn scan_projects() -> Result<Vec<ClaudeProject>, String> {
    let base_path = get_base_path().ok_or("ZCode base path not found")?;
    scan_projects_from_path(&base_path)
}

/// Scan `ZCode` projects from a specific base path.
pub fn scan_projects_from_path(base_path: &str) -> Result<Vec<ClaudeProject>, String> {
    let conn = open_db(base_path).ok_or("ZCode database not found")?;

    // Group by project_id first to detect multi-directory projects.
    // Same project_id can have different directories when the user moved folders;
    // those must be split into separate virtual projects (like OpenCode's global-dir- pattern).
    let mut stmt = conn
        .prepare(
            "SELECT project_id, directory, COUNT(*) as session_count,
                    MIN(time_created) as first_created, MAX(time_updated) as last_updated
             FROM session
             WHERE parent_id IS NULL
             GROUP BY project_id, directory",
        )
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let project_id: String = row.get(0)?;
            let directory: String = row.get(1)?;
            let session_count: usize = row.get(2)?;
            let first_created: Option<u64> = row.get(3)?;
            let last_updated: Option<u64> = row.get(4)?;
            Ok((
                project_id,
                directory,
                session_count,
                first_created,
                last_updated,
            ))
        })
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    // Collect rows to detect multi-directory project_ids
    #[allow(clippy::type_complexity)]
    let raw: Vec<(String, String, usize, Option<u64>, Option<u64>)> =
        rows.filter_map(std::result::Result::ok).collect();

    // Count directories per project_id (consume references first)
    let dir_count: std::collections::HashMap<String, usize> = {
        let mut m = std::collections::HashMap::new();
        for (pid, _, _, _, _) in &raw {
            *m.entry(pid.clone()).or_insert(0) += 1;
        }
        m
    };

    let mut projects: Vec<ClaudeProject> = raw
        .into_iter()
        .map(
            |(project_id, directory, session_count, first_created, last_updated)| {
                // Prefer the last segment of directory for display name;
                // fall back to last segment of project_id if directory is empty.
                let name = if directory.trim().is_empty() {
                    extract_project_name(&project_id)
                } else {
                    Path::new(&directory)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| extract_project_name(&project_id))
                };
                let actual_path = if directory.trim().is_empty() {
                    extract_actual_path(&project_id)
                } else {
                    directory.clone()
                };
                let last_modified =
                    epoch_ms_to_rfc3339(last_updated.unwrap_or(0).max(first_created.unwrap_or(0)));

                // When a project_id has multiple directories, disambiguate the
                // virtual path with a directory hash (like OpenCode's global-dir-).
                let path = if dir_count.get(project_id.as_str()).copied().unwrap_or(0) > 1 {
                    let hash = stable_directory_hash(&directory);
                    format!("zcode://{project_id}-dir-{hash}")
                } else {
                    format!("zcode://{project_id}")
                };

                ClaudeProject {
                    name,
                    path,
                    actual_path,
                    session_count,
                    message_count: 0,
                    last_modified,
                    git_info: None,
                    provider: Some("zcode".to_string()),
                    storage_type: Some("sqlite".to_string()),
                    custom_directory_label: None,
                }
            },
        )
        .collect();

    projects.sort_by(|a, b| b.last_modified.cmp(&a.last_modified));
    Ok(projects)
}

/// Load sessions for a `ZCode` project
pub fn load_sessions(
    project_path: &str,
    _exclude_sidechain: bool,
) -> Result<Vec<ClaudeSession>, String> {
    let base_path = get_base_path().ok_or_else(|| "ZCode not found".to_string())?;
    load_sessions_from_path(&base_path, project_path)
}

/// Load sessions for a `ZCode` project from a specific base path.
pub fn load_sessions_from_path(
    base_path: &str,
    project_path: &str,
) -> Result<Vec<ClaudeSession>, String> {
    let (project_id, dir_hash) = parse_project_path(project_path)?;

    let conn = open_db(base_path).ok_or_else(|| "ZCode database not found".to_string())?;

    // When a directory hash is present (multi-dir project), we need to find
    // the matching directory value. Query all directories for this project_id
    // and match by hash.
    let directory_filter = if let Some(ref hash) = dir_hash {
        let mut dir_stmt = conn
            .prepare("SELECT DISTINCT directory FROM session WHERE project_id = ?1")
            .map_err(|e| format!("ZCode query failed: {e}"))?;

        let directories: Vec<String> = dir_stmt
            .query_map([project_id.clone()], |row| row.get(0))
            .map_err(|e| format!("ZCode query failed: {e}"))?
            .filter_map(std::result::Result::ok)
            .collect();

        directories
            .into_iter()
            .find(|d| stable_directory_hash(d) == *hash)
    } else {
        None
    };

    let sql = if directory_filter.is_some() {
        "SELECT s.id, s.title, s.time_created, s.time_updated,
                (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) as message_count
         FROM session s
         WHERE s.project_id = ?1 AND s.parent_id IS NULL AND s.directory = ?2
         ORDER BY s.time_updated DESC"
    } else {
        "SELECT s.id, s.title, s.time_created, s.time_updated,
                (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) as message_count
         FROM session s
         WHERE s.project_id = ?1 AND s.parent_id IS NULL
         ORDER BY s.time_updated DESC"
    };

    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    let sessions: Vec<ClaudeSession> = if let Some(ref dir) = directory_filter {
        stmt.query_map(rusqlite::params![project_id, dir], |row| {
            let session_id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let time_created: u64 = row.get(2)?;
            let time_updated: u64 = row.get(3)?;
            let message_count: usize = row.get(4)?;

            let created_at = epoch_ms_to_rfc3339(time_created);
            let updated_at = epoch_ms_to_rfc3339(time_updated);

            Ok(ClaudeSession {
                session_id: format!("zcode://{session_id}"),
                actual_session_id: session_id.clone(),
                file_path: format!("zcode://{project_id}/{session_id}"),
                project_name: String::new(),
                message_count,
                first_message_time: created_at.clone(),
                last_message_time: updated_at.clone(),
                last_modified: updated_at,
                has_tool_use: false,
                has_errors: false,
                summary: if title.is_empty() { None } else { Some(title) },
                is_renamed: false,
                provider: Some("zcode".to_string()),
                storage_type: Some("sqlite".to_string()),
                entrypoint: None,
            })
        })
        .map_err(|e| format!("ZCode query failed: {e}"))?
        .filter_map(std::result::Result::ok)
        .collect()
    } else {
        stmt.query_map([project_id.clone()], |row| {
            let session_id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let time_created: u64 = row.get(2)?;
            let time_updated: u64 = row.get(3)?;
            let message_count: usize = row.get(4)?;

            let created_at = epoch_ms_to_rfc3339(time_created);
            let updated_at = epoch_ms_to_rfc3339(time_updated);

            Ok(ClaudeSession {
                session_id: format!("zcode://{session_id}"),
                actual_session_id: session_id.clone(),
                file_path: format!("zcode://{project_id}/{session_id}"),
                project_name: String::new(),
                message_count,
                first_message_time: created_at.clone(),
                last_message_time: updated_at.clone(),
                last_modified: updated_at,
                has_tool_use: false,
                has_errors: false,
                summary: if title.is_empty() { None } else { Some(title) },
                is_renamed: false,
                provider: Some("zcode".to_string()),
                storage_type: Some("sqlite".to_string()),
                entrypoint: None,
            })
        })
        .map_err(|e| format!("ZCode query failed: {e}"))?
        .filter_map(std::result::Result::ok)
        .collect()
    };

    Ok(sessions)
}

/// Load messages for a `ZCode` session
pub fn load_messages(session_path: &str) -> Result<Vec<ClaudeMessage>, String> {
    let base_path = get_base_path().ok_or_else(|| "ZCode not found".to_string())?;
    let (_project_id, _dir_hash, session_id) = parse_session_path(session_path)?;
    let conn = open_db(&base_path).ok_or_else(|| "ZCode database not found".to_string())?;
    load_messages_with_conn(&conn, &session_id, &base_path)
}

fn load_messages_with_conn(
    conn: &Connection,
    session_id: &str,
    base_path: &str,
) -> Result<Vec<ClaudeMessage>, String> {
    let mut msg_stmt = conn
        .prepare(
            "SELECT id, data FROM message
             WHERE session_id = ?1
             ORDER BY time_created, id",
        )
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    let mut part_stmt = conn
        .prepare(
            "SELECT data FROM part
             WHERE message_id = ?1
             ORDER BY id",
        )
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    let msg_rows = msg_stmt
        .query_map([session_id], |row| {
            let msg_id: String = row.get(0)?;
            let data_json: String = row.get(1)?;
            Ok((msg_id, data_json))
        })
        .map_err(|e| format!("ZCode query failed: {e}"))?;

    let mut messages = Vec::new();

    for msg_row in msg_rows.flatten() {
        let (msg_id, data_json) = msg_row;

        let val: Value = match serde_json::from_str(&data_json) {
            Ok(v) => v,
            Err(_) => continue,
        };

        // Skip synthetic messages
        if val.get("synthetic").and_then(Value::as_u64) == Some(1) {
            continue;
        }

        let role = val.get("role").and_then(|v| v.as_str()).unwrap_or("user");

        let created_at = val
            .get("time")
            .and_then(|t| t.get("created"))
            .and_then(Value::as_u64)
            .map(epoch_ms_to_rfc3339)
            .unwrap_or_default();

        let parent_uuid = val
            .get("parentID")
            .and_then(|v| v.as_str())
            .map(String::from);

        let model = val
            .get("modelID")
            .and_then(|v| v.as_str())
            .map(String::from);

        let usage = val.get("tokens").map(|t| TokenUsage {
            input_tokens: t.get("input").and_then(Value::as_u64).map(|v| v as u32),
            output_tokens: t.get("output").and_then(Value::as_u64).map(|v| v as u32),
            cache_creation_input_tokens: None,
            cache_read_input_tokens: None,
            service_tier: None,
        });

        let cost_usd = val.get("cost").and_then(Value::as_f64);

        let finish = val.get("finish").and_then(|v| v.as_str()).map(String::from);

        let part_rows = part_stmt.query_map([&msg_id], |row| {
            let part_data: String = row.get(0)?;
            Ok(part_data)
        });

        let part_values: Vec<Value> = match part_rows {
            Ok(rows) => rows
                .flatten()
                .filter_map(|data| serde_json::from_str(&data).ok())
                .collect(),
            Err(_) => Vec::new(),
        };

        let (content_value, parts_usage, parts_cost) = process_parts(&part_values, base_path);

        // Use message-level usage/cost if present, otherwise fall back to parts-derived
        let final_usage = usage.or(parts_usage);
        let final_cost = cost_usd.or(parts_cost);

        let message_type = match role {
            "assistant" => "assistant",
            "system" => "system",
            _ => "user",
        };

        messages.push(ClaudeMessage {
            uuid: msg_id,
            parent_uuid,
            session_id: session_id.to_string(),
            timestamp: created_at,
            message_type: message_type.to_string(),
            content: content_value,
            project_name: None,
            tool_use: None,
            tool_use_result: None,
            is_sidechain: None,
            usage: final_usage,
            role: Some(role.to_string()),
            model,
            stop_reason: finish,
            cost_usd: final_cost,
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
            provider: Some("zcode".to_string()),
        });
    }

    Ok(messages)
}

/// Search `ZCode` sessions for a query string
pub fn search(query: &str, limit: usize) -> Result<Vec<ClaudeMessage>, String> {
    let base_path = get_base_path().ok_or_else(|| "ZCode not found".to_string())?;
    search_from_path(&base_path, query, limit)
}

/// Search `ZCode` sessions from a specific base path.
pub fn search_from_path(
    base_path: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<ClaudeMessage>, String> {
    let conn = open_db(base_path).ok_or_else(|| "ZCode database not found".to_string())?;

    let query_lower = query.to_lowercase();
    let escaped = escape_like_pattern(&query_lower);
    let search_pattern = format!("%{escaped}%");

    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT p.session_id FROM part p
             WHERE LOWER(p.data) LIKE ?1 ESCAPE '\\'",
        )
        .map_err(|e| format!("ZCode search query failed: {e}"))?;

    let session_ids: Vec<String> = stmt
        .query_map(rusqlite::params![&search_pattern], |row| row.get(0))
        .map_err(|e| format!("ZCode search query failed: {e}"))?
        .filter_map(std::result::Result::ok)
        .collect();

    if session_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut results = Vec::new();
    for sid in &session_ids {
        if let Ok(messages) = load_messages_with_conn(&conn, sid, base_path) {
            for msg in messages {
                if results.len() >= limit {
                    return Ok(results);
                }
                if let Some(content) = &msg.content {
                    if search_json_value_case_insensitive(content, &query_lower) {
                        results.push(msg);
                    }
                }
            }
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn create_test_db(dir: &std::path::Path) -> Connection {
        let db_dir = dir.join("db");
        fs::create_dir_all(&db_dir).unwrap();
        let db_path = db_dir.join("db.sqlite");
        let conn = Connection::open(&db_path).expect("create test db");
        conn.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                directory TEXT NOT NULL DEFAULT '',
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                parent_id TEXT
            );
            CREATE TABLE message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                data TEXT NOT NULL
            );
            CREATE TABLE part (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL,
                session_id TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL,
                data TEXT NOT NULL
            );",
        )
        .expect("create tables");
        conn
    }

    fn seed_test_data(conn: &Connection) {
        // Project with 2 top-level sessions (same directory)
        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_001",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Test session 1",
                "C:\\Users\\Ruskin\\desktop\\26\\sitevision",
                1700000000000_i64,
                1700000050000_i64
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_002",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Test session 2",
                "C:\\Users\\Ruskin\\desktop\\26\\sitevision",
                1700000100000_i64,
                1700000150000_i64
            ],
        )
        .unwrap();

        // Child session (should be excluded)
        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated, parent_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "sess_child_001",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Child session",
                "C:\\Users\\Ruskin\\desktop\\26\\sitevision",
                1700000200000_i64,
                1700000250000_i64,
                "sess_001"
            ],
        )
        .unwrap();

        // Different project
        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_003",
                "proj_c-users-ruskin-projects-myapp",
                "Other project session",
                "C:\\Users\\Ruskin\\projects\\myapp",
                1700000300000_i64,
                1700000350000_i64
            ],
        )
        .unwrap();

        // Messages for sess_001
        conn.execute(
            "INSERT INTO message (id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                "msg_001",
                "sess_001",
                1700000010000_i64,
                1700000010000_i64,
                r#"{"role":"user","time":{"created":1700000010000}}"#
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO message (id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                "msg_002",
                "sess_001",
                1700000020000_i64,
                1700000020000_i64,
                r#"{"role":"assistant","time":{"created":1700000020000},"parentID":"msg_001","modelID":"test-model","tokens":{"input":100,"output":50},"cost":0.01}"#
            ],
        )
        .unwrap();

        // Synthetic message (should be filtered)
        conn.execute(
            "INSERT INTO message (id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                "msg_003",
                "sess_001",
                1700000030000_i64,
                1700000030000_i64,
                r#"{"role":"system","time":{"created":1700000030000},"synthetic":1}"#
            ],
        )
        .unwrap();

        // Parts for msg_001 (text)
        conn.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "prt_001",
                "msg_001",
                "sess_001",
                1700000010000_i64,
                1700000010000_i64,
                r#"{"type":"text","text":"Hello from user"}"#
            ],
        )
        .unwrap();

        // Parts for msg_002 (text + reasoning + step-finish)
        conn.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "prt_002",
                "msg_002",
                "sess_001",
                1700000020000_i64,
                1700000020000_i64,
                r#"{"type":"reasoning","text":"Let me think about this"}"#
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "prt_003",
                "msg_002",
                "sess_001",
                1700000021000_i64,
                1700000021000_i64,
                r#"{"type":"text","text":"Hello from assistant"}"#
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "prt_004",
                "msg_002",
                "sess_001",
                1700000022000_i64,
                1700000022000_i64,
                r#"{"type":"step-finish","reason":"completed","cost":0.02,"tokens":{"input":200,"output":100,"reasoning":50,"cache":{"read":10,"write":20}}}"#
            ],
        )
        .unwrap();
    }

    #[test]
    fn sqlite_scan_projects_groups_by_project_id() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());
        seed_test_data(&conn);
        drop(conn);

        let projects = scan_projects_from_path(&tmp.path().to_string_lossy()).unwrap();
        // Two distinct project_ids (each with a single directory)
        assert_eq!(projects.len(), 2);

        let sitevision = projects
            .iter()
            .find(|p| p.path.contains("sitevision"))
            .expect("sitevision project should exist");
        assert_eq!(sitevision.session_count, 2); // Only top-level sessions
                                                 // Name comes from directory column's last segment
        assert_eq!(sitevision.name, "sitevision");
        // actual_path comes from directory column
        assert_eq!(
            sitevision.actual_path,
            "C:\\Users\\Ruskin\\desktop\\26\\sitevision"
        );
        assert_eq!(sitevision.provider, Some("zcode".to_string()));
        assert_eq!(sitevision.storage_type, Some("sqlite".to_string()));

        let myapp = projects
            .iter()
            .find(|p| p.path.contains("myapp"))
            .expect("myapp project should exist");
        assert_eq!(myapp.session_count, 1);
        assert_eq!(myapp.name, "myapp");
        assert_eq!(myapp.actual_path, "C:\\Users\\Ruskin\\projects\\myapp");
    }

    #[test]
    fn sqlite_load_sessions_returns_top_level_only() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());
        seed_test_data(&conn);
        drop(conn);

        let project_path = "zcode://proj_c-users-ruskin-desktop-26-sitevision";
        let sessions =
            load_sessions_from_path(&tmp.path().to_string_lossy(), project_path).unwrap();

        // Only 2 top-level sessions (child excluded by parent_id IS NULL)
        assert_eq!(sessions.len(), 2);
        assert!(sessions
            .iter()
            .all(|s| !s.actual_session_id.contains("child")));
        assert_eq!(sessions[0].provider, Some("zcode".to_string()));
        assert_eq!(sessions[0].storage_type, Some("sqlite".to_string()));
    }

    #[test]
    fn sqlite_load_messages_parses_parts() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());
        seed_test_data(&conn);
        drop(conn);

        let base_path = tmp.path().to_string_lossy().to_string();
        let session_path = "zcode://proj_c-users-ruskin-desktop-26-sitevision/sess_001";
        let (_project_id, _dir_hash, session_id) = parse_session_path(session_path).unwrap();
        let conn2 = open_db(&base_path).unwrap();
        let messages = load_messages_with_conn(&conn2, &session_id, &base_path).unwrap();

        // 2 messages (synthetic filtered out)
        assert_eq!(messages.len(), 2);

        // First message: user with text part
        assert_eq!(messages[0].uuid, "msg_001");
        assert_eq!(messages[0].role, Some("user".to_string()));
        let content = messages[0].content.as_ref().unwrap();
        assert_eq!(content[0]["type"], "text");
        assert_eq!(content[0]["text"], "Hello from user");

        // Second message: assistant with reasoning + text + step-finish
        assert_eq!(messages[1].uuid, "msg_002");
        assert_eq!(messages[1].role, Some("assistant".to_string()));
        assert_eq!(messages[1].model, Some("test-model".to_string()));
        let content = messages[1].content.as_ref().unwrap();
        // reasoning -> thinking
        assert_eq!(content[0]["type"], "thinking");
        assert_eq!(content[0]["thinking"], "Let me think about this");
        // text
        assert_eq!(content[1]["type"], "text");
        assert_eq!(content[1]["text"], "Hello from assistant");
        // step-finish -> opencode_step
        assert_eq!(content[2]["type"], "opencode_step");
        assert_eq!(content[2]["reason"], "completed");
        assert_eq!(content[2]["cost"], 0.02);

        // Usage: message-level takes priority over parts-derived
        assert!(messages[1].usage.is_some());
        let usage = messages[1].usage.as_ref().unwrap();
        assert_eq!(usage.input_tokens, Some(100));
        assert_eq!(usage.output_tokens, Some(50));

        // Cost: message-level takes priority
        assert_eq!(messages[1].cost_usd, Some(0.01));
    }

    #[test]
    fn sqlite_load_messages_filters_synthetic() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());
        seed_test_data(&conn);
        drop(conn);

        let base_path = tmp.path().to_string_lossy().to_string();
        let session_path = "zcode://proj_c-users-ruskin-desktop-26-sitevision/sess_001";
        let (_project_id, _dir_hash, session_id) = parse_session_path(session_path).unwrap();
        let conn2 = open_db(&base_path).unwrap();
        let messages = load_messages_with_conn(&conn2, &session_id, &base_path).unwrap();

        // msg_003 has synthetic=1 and should be filtered
        assert!(!messages.iter().any(|m| m.uuid == "msg_003"));
    }

    #[test]
    fn sqlite_search_finds_matching_parts() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());
        seed_test_data(&conn);
        drop(conn);

        let results =
            search_from_path(&tmp.path().to_string_lossy(), "hello from user", 10).unwrap();
        assert!(!results.is_empty());
        assert!(results.iter().any(|m| m
            .content
            .as_ref()
            .is_some_and(|c| c.to_string().contains("Hello from user"))));

        // Search for non-existent text
        let none_result =
            search_from_path(&tmp.path().to_string_lossy(), "nonexistent_xyz", 10).unwrap();
        assert!(none_result.is_empty());
    }

    #[test]
    fn artifact_path_security_rejects_traversal() {
        // is_safe_storage_id rejects path traversal components
        assert!(!is_safe_storage_id("../etc/passwd"));
        assert!(!is_safe_storage_id("sess_001/../../etc/passwd"));
        assert!(!is_safe_storage_id(".."));
        assert!(!is_safe_storage_id(""));

        // Valid IDs pass
        assert!(is_safe_storage_id("sess_001"));
        assert!(is_safe_storage_id(
            "proj_c-users-ruskin-desktop-26-sitevision"
        ));
    }

    #[test]
    fn detect_checks_table_existence() {
        let tmp = tempfile::tempdir().unwrap();

        // Create the db directory structure but with missing tables
        let db_dir = tmp.path().join("db");
        fs::create_dir_all(&db_dir).unwrap();
        let db_path = db_dir.join("db.sqlite");
        let conn = Connection::open(&db_path).unwrap();
        // Only create session table, not message
        conn.execute_batch("CREATE TABLE session (id TEXT PRIMARY KEY);")
            .unwrap();
        drop(conn);

        // open_db opens read-only, but tables_exist only reads sqlite_master
        let conn2 = open_db(&tmp.path().to_string_lossy()).unwrap();
        assert!(!tables_exist(&conn2)); // message table missing
        drop(conn2);

        // Now add message table using read-write connection
        let conn3 = Connection::open(&db_path).unwrap();
        conn3
            .execute_batch("CREATE TABLE message (id TEXT PRIMARY KEY);")
            .unwrap();
        drop(conn3);

        let conn4 = open_db(&tmp.path().to_string_lossy()).unwrap();
        assert!(tables_exist(&conn4));
    }

    #[test]
    fn extract_project_name_from_proj_id() {
        assert_eq!(
            extract_project_name("proj_c-users-ruskin-desktop-26-sitevision"),
            "sitevision"
        );
        assert_eq!(
            extract_project_name("proj_c-users-ruskin-projects-myapp"),
            "myapp"
        );
        assert_eq!(extract_project_name("proj_home-user-code"), "code");
    }

    #[test]
    fn extract_actual_path_from_proj_id() {
        // Windows-style: drive letter is uppercased, rest stays as-is from the encoded id
        let path = extract_actual_path("proj_c-users-ruskin-desktop-26-sitevision");
        assert_eq!(path, "C:\\users\\ruskin\\desktop\\26\\sitevision");

        // Single drive letter
        let path = extract_actual_path("proj_c-users-ruskin");
        assert_eq!(path, "C:\\users\\ruskin");
    }

    #[test]
    fn parse_project_path_validates_prefix() {
        // Without dir hash
        let (id, hash) = parse_project_path("zcode://proj_abc").unwrap();
        assert_eq!(id, "proj_abc");
        assert!(hash.is_none());

        // With dir hash
        let (id, hash) = parse_project_path("zcode://proj_abc-dir-0a1b2c3d4e5f6a7b").unwrap();
        assert_eq!(id, "proj_abc");
        assert_eq!(hash, Some("0a1b2c3d4e5f6a7b".to_string()));

        assert!(parse_project_path("zcode://abc").is_err()); // missing proj_ prefix
        assert!(parse_project_path("opencode://proj_abc").is_err()); // wrong scheme
    }

    #[test]
    fn parse_session_path_validates_prefixes() {
        // Without dir hash
        let (pid, hash, sid) = parse_session_path("zcode://proj_abc/sess_001").unwrap();
        assert_eq!(pid, "proj_abc");
        assert!(hash.is_none());
        assert_eq!(sid, "sess_001");

        // With dir hash
        let (pid, hash, sid) =
            parse_session_path("zcode://proj_abc-dir-0a1b2c3d4e5f6a7b/sess_001").unwrap();
        assert_eq!(pid, "proj_abc");
        assert_eq!(hash, Some("0a1b2c3d4e5f6a7b".to_string()));
        assert_eq!(sid, "sess_001");

        assert!(parse_session_path("zcode://abc/sess_001").is_err()); // missing proj_
        assert!(parse_session_path("zcode://proj_abc/001").is_err()); // missing sess_
    }

    #[test]
    fn compaction_part_produces_text() {
        let parts = vec![json!({
            "type": "compaction",
            "preCompactTokenCount": 50000,
            "truePostCompactTokenCount": 10000
        })];
        let (content, _usage, _cost) = process_parts(&parts, "/tmp");
        let items = content.unwrap();
        assert_eq!(items[0]["type"], "text");
        let text = items[0]["text"].as_str().unwrap();
        assert!(text.contains("50000"));
        assert!(text.contains("10000"));
        assert!(text.contains("compacted"));
    }

    #[test]
    fn tool_part_completed_with_result() {
        let parts = vec![json!({
            "type": "tool",
            "tool": "Read",
            "callID": "call_001",
            "state": {
                "status": "completed",
                "input": {"file_path": "/test.txt"},
                "output": "file content here"
            }
        })];
        let (content, _usage, _cost) = process_parts(&parts, "/tmp");
        let binding = content.unwrap();
        let items = binding.as_array().unwrap();
        // tool_use + tool_result
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["type"], "tool_use");
        assert_eq!(items[0]["name"], "Read");
        assert_eq!(items[1]["type"], "tool_result");
        assert_eq!(items[1]["tool_use_id"], "call_001");
        assert_eq!(items[1]["content"], "file content here");
    }

    #[test]
    fn tool_part_error_with_is_error() {
        let parts = vec![json!({
            "type": "tool",
            "tool": "Bash",
            "callID": "call_002",
            "state": {
                "status": "error",
                "input": {"command": "bad_cmd"},
                "error": "command not found"
            }
        })];
        let (content, _usage, _cost) = process_parts(&parts, "/tmp");
        let binding = content.unwrap();
        let items = binding.as_array().unwrap();
        assert_eq!(items[1]["type"], "tool_result");
        assert_eq!(items[1]["is_error"], true);
        assert_eq!(items[1]["content"], "command not found");
    }

    #[test]
    fn multi_directory_project_splits_into_virtual_projects() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());

        // Same project_id, two different directories (user moved the folder)
        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_a1",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Session in old dir",
                "C:\\Users\\Ruskin\\desktop\\26\\sitevision",
                1700000000000_i64,
                1700000050000_i64
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_a2",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Session in new dir",
                "D:\\Projects\\sitevision",
                1700000100000_i64,
                1700000150000_i64
            ],
        )
        .unwrap();

        drop(conn);

        let projects = scan_projects_from_path(&tmp.path().to_string_lossy()).unwrap();

        // Same project_id with 2 directories → 2 virtual projects
        assert_eq!(projects.len(), 2);

        // Both should have -dir- suffix
        assert!(projects[0].path.contains("-dir-"));
        assert!(projects[1].path.contains("-dir-"));

        // Each has 1 session
        assert_eq!(projects[0].session_count, 1);
        assert_eq!(projects[1].session_count, 1);

        // Names come from directory's last segment
        let names: Vec<&str> = projects.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"sitevision"));

        // actual_path comes from directory column
        let paths: Vec<&str> = projects.iter().map(|p| p.actual_path.as_str()).collect();
        assert!(paths.contains(&"C:\\Users\\Ruskin\\desktop\\26\\sitevision"));
        assert!(paths.contains(&"D:\\Projects\\sitevision"));
    }

    #[test]
    fn load_sessions_filters_by_directory_hash() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());

        // Same project_id, two directories
        let dir1 = "C:\\Users\\Ruskin\\desktop\\26\\sitevision";
        let dir2 = "D:\\Projects\\sitevision";

        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_b1",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Session in dir1",
                dir1,
                1700000000000_i64,
                1700000050000_i64
            ],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_b2",
                "proj_c-users-ruskin-desktop-26-sitevision",
                "Session in dir2",
                dir2,
                1700000100000_i64,
                1700000150000_i64
            ],
        )
        .unwrap();

        drop(conn);

        // Load sessions for the first directory using its hash
        let hash1 = stable_directory_hash(dir1);
        let project_path = format!("zcode://proj_c-users-ruskin-desktop-26-sitevision-dir-{hash1}");
        let sessions =
            load_sessions_from_path(&tmp.path().to_string_lossy(), &project_path).unwrap();

        // Should only get sessions from dir1
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].actual_session_id, "sess_b1");
        assert_eq!(sessions[0].summary, Some("Session in dir1".to_string()));

        // Load sessions for the second directory
        let hash2 = stable_directory_hash(dir2);
        let project_path2 =
            format!("zcode://proj_c-users-ruskin-desktop-26-sitevision-dir-{hash2}");
        let sessions2 =
            load_sessions_from_path(&tmp.path().to_string_lossy(), &project_path2).unwrap();

        assert_eq!(sessions2.len(), 1);
        assert_eq!(sessions2[0].actual_session_id, "sess_b2");
    }

    #[test]
    fn single_directory_project_has_no_dir_suffix() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = create_test_db(tmp.path());

        // Single directory — no -dir- suffix needed
        conn.execute(
            "INSERT INTO session (id, project_id, title, directory, time_created, time_updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                "sess_c1",
                "proj_c-users-ruskin-projects-myapp",
                "My app session",
                "C:\\Users\\Ruskin\\projects\\myapp",
                1700000000000_i64,
                1700000050000_i64
            ],
        )
        .unwrap();

        drop(conn);

        let projects = scan_projects_from_path(&tmp.path().to_string_lossy()).unwrap();
        assert_eq!(projects.len(), 1);
        // No -dir- suffix for single-directory projects
        assert!(!projects[0].path.contains("-dir-"));
        assert_eq!(
            projects[0].path,
            "zcode://proj_c-users-ruskin-projects-myapp"
        );
    }
}
