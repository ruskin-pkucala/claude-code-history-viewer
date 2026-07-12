//! Tauri commands for reading taskdoc markdown files.
//!
//! taskdocs are LLM-generated session summaries living at
//! `<project-root>/.planning/taskdocs/<slug>_<session-prefix>.taskdoc.md`.
//! This module only *reads* them — it never writes or generates. The view
//! layer treats missing files/dirs as "not yet generated" (empty state).
//!
//! Security: mirrors `commands::daily_report` — `read_taskdoc` accepts a
//! caller-supplied `file_path` and rejects anything that does not canonicalize
//! under the supplied `dir`. File-name guard accepts any `*.taskdoc.md` name;
//! the authoritative session identity comes from the frontmatter `session:`
//! field, not the file name (slug is project-specific and unstable).

use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// Matches taskdoc file names: any slug prefix + `_` + hex session prefix,
/// ending in `.taskdoc.md`. The slug is project-specific and may contain
/// letters/digits/dashes. This guard only checks the *shape*; the real
/// session identity is read from frontmatter.
static TASKDOC_NAME_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_-]*\.taskdoc\.md$").expect("valid regex"));

/// Matches the `session:` line inside YAML frontmatter. Captures the UUID.
static SESSION_LINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?m)^session:\s*(\S+)\s*$").expect("valid regex"));

/// Matches the `project:` line inside YAML frontmatter. Captures the slug.
static PROJECT_LINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?m)^project:\s*(\S+)\s*$").expect("valid regex"));

/// Matches the `generated:` line inside YAML frontmatter. Captures the date string
/// (e.g. `2026-07-12`). Used for client-side relative-time display + sort by recency.
static GENERATED_LINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?m)^generated:\s*(\S+)\s*$").expect("valid regex"));

/// Metadata describing a single taskdoc file, returned to the frontend.
///
/// `session` is parsed from frontmatter (the authoritative identity), so it
/// survives file renames. `file_name` is the original name for `read_taskdoc`.
/// `generated_at` is the frontmatter `generated:` date for relative-time display
/// and recency sorting; empty string if absent (frontend falls back to `file_name` sort).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskdocMeta {
    /// Full session UUID from frontmatter. Empty string if frontmatter missing
    /// or malformed — frontend should skip such files.
    pub session: String,
    /// Project slug from frontmatter.
    pub project: String,
    /// Original file name (e.g. `cchv_5ed9044c.taskdoc.md`).
    pub file_name: String,
    /// File size in bytes, for cheap client-side sorting/display.
    pub size_bytes: u64,
    /// Frontmatter `generated:` date string (e.g. `2026-07-12`). Empty if absent;
    /// frontend sorts empty to the tail and shows no relative time.
    pub generated_at: String,
}

/// Strip the Windows `\\?\` verbatim prefix so `starts_with` comparisons are
/// like-for-like. Without this, canonicalized paths on Windows get a prefix
/// that the literal `dir` argument lacks, and valid files are rejected.
fn strip_windows_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    s.strip_prefix(r"\\?\")
        .map(PathBuf::from)
        .unwrap_or_else(|| p.to_path_buf())
}

/// Parse `session:`, `project:`, and `generated:` from the frontmatter of a taskdoc file.
///
/// Returns `(session, project, generated)`, any possibly empty if the line is absent.
/// Reads only the first ~2KB to stay cheap on large files.
fn parse_frontmatter_id(path: &Path) -> (String, String, String) {
    let Ok(bytes) = fs::read(path) else {
        return (String::new(), String::new(), String::new());
    };
    // Frontmatter is at the top; reading the whole file is fine for taskdocs
    // (4-21KB typical), but bound the search to the first 2KB defensively.
    let head = &bytes[..bytes.len().min(2048)];
    let text = String::from_utf8_lossy(head);

    let session = SESSION_LINE_RE
        .captures(&text)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();
    let project = PROJECT_LINE_RE
        .captures(&text)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();
    let generated = GENERATED_LINE_RE
        .captures(&text)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();
    (session, project, generated)
}

/// List all taskdoc files directly inside `dir`, returning parsed frontmatter
/// metadata. Files with missing/malformed `session:` are still returned but
/// with an empty `session` string — frontend filters them.
#[tauri::command]
pub async fn list_taskdocs(dir: String) -> Result<Vec<TaskdocMeta>, String> {
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        // Missing/unconfigured directory → empty list, not an error. The
        // frontend shows the "no taskdoc yet" empty state.
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&root).map_err(|e| format!("Failed to read directory: {e}"))?;

    let mut docs: Vec<TaskdocMeta> = entries
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_file() {
                return None;
            }
            let file_name = entry.file_name().to_string_lossy().into_owned();
            if !TASKDOC_NAME_RE.is_match(&file_name) {
                return None;
            }
            let path = entry.path();
            let (session, project, generated_at) = parse_frontmatter_id(&path);
            let size_bytes = entry.metadata().ok()?.len();
            Some(TaskdocMeta {
                session,
                project,
                file_name,
                size_bytes,
                generated_at,
            })
        })
        .collect();

    // Stable sort by file name so ordering is deterministic across reloads.
    docs.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(docs)
}

/// Read the full markdown contents of a single taskdoc file.
///
/// `file_path` and `dir` are canonicalized and compared so that a path like
/// `../../etc/passwd` is rejected when it does not resolve under `dir`.
#[tauri::command]
pub async fn read_taskdoc(file_path: String, dir: String) -> Result<String, String> {
    let target = PathBuf::from(&file_path);

    // Guard 1: the file *name* must match the taskdoc shape.
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid file path".to_string())?;
    if !TASKDOC_NAME_RE.is_match(file_name) {
        return Err("Invalid taskdoc file name".to_string());
    }

    // Guard 2: the canonicalized target must live under the canonicalized dir.
    let root = PathBuf::from(&dir);
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("Invalid taskdoc directory: {e}"))?;
    let canonical_root = strip_windows_prefix(&canonical_root);

    let canonical_target = target
        .canonicalize()
        .map_err(|e| format!("Invalid taskdoc path: {e}"))?;
    let canonical_target = strip_windows_prefix(&canonical_target);

    if !canonical_target.starts_with(&canonical_root) {
        return Err("Taskdoc path is outside the configured directory".to_string());
    }

    fs::read_to_string(&canonical_target).map_err(|e| format!("Failed to read taskdoc: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    const SAMPLE_FRONTMATTER: &str = "\
---
session: 5ed9044c-3908-4ff6-886e-41baf92d2a56
project: claude-code-history-viewer
generated: 2026-07-11
source: offline-llm
messageCount: 524
generator: main
---

# Session 任务线
";

    #[test]
    fn taskdoc_name_re_accepts_valid_names() {
        assert!(TASKDOC_NAME_RE.is_match("cchv_5ed9044c.taskdoc.md"));
        assert!(TASKDOC_NAME_RE.is_match("labpulse_50c1fcb1.taskdoc.md"));
        assert!(TASKDOC_NAME_RE.is_match("sitevision_6a6d001a.taskdoc.md"));
    }

    #[test]
    fn taskdoc_name_re_rejects_invalid() {
        assert!(!TASKDOC_NAME_RE.is_match("README.md"));
        assert!(!TASKDOC_NAME_RE.is_match("2026-07-10.md"));
        assert!(!TASKDOC_NAME_RE.is_match("cchv_5ed9044c.md"));
        assert!(!TASKDOC_NAME_RE.is_match("..taskdoc.md"));
        assert!(!TASKDOC_NAME_RE.is_match("cchv_5ed9044c.taskdoc.md.bak"));
    }

    #[test]
    fn parse_frontmatter_extracts_session_project_generated() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("cchv_5ed9044c.taskdoc.md");
        fs::write(&file, SAMPLE_FRONTMATTER).expect("write");

        let (session, project, generated) = parse_frontmatter_id(&file);
        assert_eq!(session, "5ed9044c-3908-4ff6-886e-41baf92d2a56");
        assert_eq!(project, "claude-code-history-viewer");
        assert_eq!(generated, "2026-07-11");
    }

    #[test]
    fn parse_frontmatter_missing_returns_empty() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("cchv_5ed9044c.taskdoc.md");
        fs::write(&file, "# No frontmatter\nbody").expect("write");

        let (session, project, generated) = parse_frontmatter_id(&file);
        assert!(session.is_empty());
        assert!(project.is_empty());
        assert!(generated.is_empty());
    }

    #[tokio::test]
    async fn list_taskdocs_returns_only_taskdoc_files() {
        let dir = tempdir().expect("tempdir");
        fs::write(
            dir.path().join("cchv_5ed9044c.taskdoc.md"),
            SAMPLE_FRONTMATTER,
        )
        .expect("write");
        fs::write(dir.path().join("README.md"), "ignore").expect("write");
        fs::create_dir(dir.path().join("subdir")).expect("mkdir");
        fs::write(
            dir.path()
                .join("subdir")
                .join("labpulse_50c1fcb1.taskdoc.md"),
            "ignore",
        )
        .expect("write");

        let docs = list_taskdocs(dir.path().to_string_lossy().to_string())
            .await
            .expect("ok");
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].session, "5ed9044c-3908-4ff6-886e-41baf92d2a56");
        assert_eq!(docs[0].project, "claude-code-history-viewer");
        assert_eq!(docs[0].file_name, "cchv_5ed9044c.taskdoc.md");
    }

    #[tokio::test]
    async fn list_taskdocs_missing_dir_is_empty_not_error() {
        let docs = list_taskdocs("/this/path/does/not/exist".to_string())
            .await
            .expect("missing dir yields empty list");
        assert!(docs.is_empty());
    }

    #[tokio::test]
    async fn read_taskdoc_rejects_traversal_outside_dir() {
        let dir = tempdir().expect("tempdir");
        let outside = tempdir().expect("tempdir");
        let escape = outside.path().join("cchv_5ed9044c.taskdoc.md");
        fs::write(&escape, "stolen").expect("write");

        let err = read_taskdoc(
            escape.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        )
        .await
        .expect_err("must reject");
        assert!(
            err.contains("outside") || err.contains("Invalid"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn read_taskdoc_rejects_bad_file_name() {
        let dir = tempdir().expect("tempdir");
        let bad = dir.path().join("README.md");
        fs::write(&bad, "x").expect("write");
        read_taskdoc(
            bad.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        )
        .await
        .expect_err("must reject non-taskdoc name");
    }

    #[tokio::test]
    async fn read_taskdoc_reads_valid_file() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("cchv_5ed9044c.taskdoc.md");
        fs::write(&file, SAMPLE_FRONTMATTER).expect("write");
        let content = read_taskdoc(
            file.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        )
        .await
        .expect("ok");
        assert!(content.contains("Session 任务线"));
    }

    /// C1 回归测试:`TaskBoard` 传的完整路径(正斜杠拼接,非纯文件名)能被 canonicalize 正确解析。
    /// 修复前 `TaskBoard` 传纯文件名,canonicalize 相对 CWD 解析失败。此测试锁定修复。
    #[tokio::test]
    async fn read_taskdoc_accepts_forward_slash_full_path() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("sitevision_6a6d001a.taskdoc.md");
        fs::write(&file, SAMPLE_FRONTMATTER).expect("write");
        // 模拟 TaskBoard.tsx 构造的路径:dir(正斜杠) + '/' + fileName
        let dir_str = dir.path().to_string_lossy().replace('\\', "/");
        let full_path = format!("{}/{}", dir_str, "sitevision_6a6d001a.taskdoc.md");
        let content = read_taskdoc(full_path, dir_str)
            .await
            .expect("正斜杠完整路径必须能被 canonicalize 解析");
        assert!(content.contains("Session 任务线"));
    }
}
