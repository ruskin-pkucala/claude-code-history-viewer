//! Tauri commands for reading "daily report" markdown files.
//!
//! Daily reports are plain `YYYY-MM-DD.md` files produced by an external
//! scheduler (the "Hermes" job). This module only *reads* them — it never
//! writes, edits, or generates content. The view layer treats missing files
//! as "not yet generated".
//!
//! Security: `read_daily_report` accepts a caller-supplied `file_path` and
//! must not be trickable into reading arbitrary files. Defense is twofold:
//!   1. The file name must match `^\d{4}-\d{2}-\d{2}\.md$` (no `..`, no
//!      absolute escape, no hidden suffixes).
//!   2. The canonicalized `file_path` must live under the canonicalized
//!      `dir` supplied in the same call (`starts_with`), so even a valid
//!      date-named file outside the configured directory is rejected. This
//!      mirrors `commands::session::is_safe_session_path`.

use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// Matches daily-report file names: exactly `YYYY-MM-DD.md`.
static DAILY_REPORT_NAME_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}\.md$").expect("valid regex"));

/// Metadata describing a single daily-report file, returned to the frontend.
///
/// `date` is parsed from the file name (not mtime) so it is stable across
/// copies and unaffected by filesystem timestamp resolution.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyReportMeta {
    /// `YYYY-MM-DD` parsed from the file name.
    pub date: String,
    /// Original file name (e.g. `2026-07-10.md`).
    pub file_name: String,
    /// File size in bytes, for cheap client-side sorting/display.
    pub size_bytes: u64,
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

/// Return the `YYYY-MM-DD` portion of a daily-report file name, or `None`
/// if the name does not match the expected shape.
fn date_from_file_name(file_name: &str) -> Option<String> {
    if !DAILY_REPORT_NAME_RE.is_match(file_name) {
        return None;
    }
    // Safe unwrap: regex guarantees the `.` exists at the expected position.
    Some(
        file_name
            .split('.')
            .next()
            .expect("regex guarantees dot")
            .to_string(),
    )
}

/// List all daily-report files directly inside `dir`, newest date first.
///
/// Only *direct children* named `YYYY-MM-DD.md` are returned — subdirectories
/// (e.g. `.tmp/`), `README*`, and any name that is not a pure ISO date are
/// ignored. Sorting is by the parsed date string in descending lexicographic
/// order, which for `YYYY-MM-DD` is identical to chronological descending.
#[tauri::command]
pub async fn list_daily_reports(dir: String) -> Result<Vec<DailyReportMeta>, String> {
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        // Treat a missing/unconfigured directory as an empty list rather than
        // an error: the frontend shows the "no reports yet" empty state, and
        // the user is not blocked by a toast on every view open.
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&root).map_err(|e| format!("Failed to read directory: {e}"))?;

    let mut reports: Vec<DailyReportMeta> = entries
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_file() {
                return None;
            }
            let file_name = entry.file_name().to_string_lossy().into_owned();
            let date = date_from_file_name(&file_name)?;
            let size_bytes = entry.metadata().ok()?.len();
            Some(DailyReportMeta {
                date,
                file_name,
                size_bytes,
            })
        })
        .collect();

    // Descending by date — lexicographic on `YYYY-MM-DD` == chronological.
    reports.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(reports)
}

/// Read the full markdown contents of a single daily-report file.
///
/// `file_path` and `dir` are canonicalized and compared so that a path like
/// `../../etc/passwd` (even if it happened to be named `2026-07-10.md`) is
/// rejected when it does not resolve under `dir`.
#[tauri::command]
pub async fn read_daily_report(file_path: String, dir: String) -> Result<String, String> {
    let target = PathBuf::from(&file_path);

    // Guard 1: the file *name* must be a pure ISO date.
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid file path".to_string())?;
    if !DAILY_REPORT_NAME_RE.is_match(file_name) {
        return Err("Invalid daily-report file name".to_string());
    }

    // Guard 2: the canonicalized target must live under the canonicalized dir.
    let root = PathBuf::from(&dir);
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("Invalid report directory: {e}"))?;
    let canonical_root = strip_windows_prefix(&canonical_root);

    let canonical_target = target
        .canonicalize()
        .map_err(|e| format!("Invalid report path: {e}"))?;
    let canonical_target = strip_windows_prefix(&canonical_target);

    if !canonical_target.starts_with(&canonical_root) {
        return Err("Report path is outside the configured directory".to_string());
    }

    fs::read_to_string(&canonical_target).map_err(|e| format!("Failed to read report: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn date_from_file_name_accepts_iso_dates() {
        assert_eq!(
            date_from_file_name("2026-07-10.md").as_deref(),
            Some("2026-07-10")
        );
    }

    #[test]
    fn date_from_file_name_rejects_non_dates() {
        assert!(date_from_file_name("README.md").is_none());
        assert!(date_from_file_name("2026-7-10.md").is_none());
        assert!(date_from_file_name("2026-07-10.txt").is_none());
        assert!(date_from_file_name("2026-07-10.md.bak").is_none());
        assert!(date_from_file_name("..md").is_none());
    }

    #[tokio::test]
    async fn list_daily_reports_returns_direct_files_sorted_desc() {
        let dir = tempdir().expect("tempdir");
        fs::write(dir.path().join("2026-07-01.md"), "a").expect("write");
        fs::write(dir.path().join("2026-07-10.md"), "bb").expect("write");
        fs::write(dir.path().join("README.md"), "ignore").expect("write");
        fs::create_dir(dir.path().join("subdir")).expect("mkdir");
        fs::write(dir.path().join("subdir").join("2026-07-05.md"), "ignore").expect("write");

        let reports = list_daily_reports(dir.path().to_string_lossy().to_string())
            .await
            .expect("ok");
        let dates: Vec<_> = reports.iter().map(|r| r.date.as_str()).collect();
        assert_eq!(dates, vec!["2026-07-10", "2026-07-01"]);
        // Size metadata is surfaced for the frontend.
        let july_10 = reports
            .iter()
            .find(|r| r.date == "2026-07-10")
            .expect("found");
        assert_eq!(july_10.size_bytes, 2);
    }

    #[tokio::test]
    async fn list_daily_reports_missing_dir_is_empty_not_error() {
        let reports = list_daily_reports("/this/path/does/not/exist".to_string())
            .await
            .expect("missing dir yields empty list");
        assert!(reports.is_empty());
    }

    #[tokio::test]
    async fn read_daily_report_rejects_traversal_outside_dir() {
        let dir = tempdir().expect("tempdir");
        // Plant a valid-looking date file *outside* the configured dir.
        let outside = tempdir().expect("tempdir");
        let escape = outside.path().join("2026-07-10.md");
        fs::write(&escape, "stolen").expect("write");

        let err = read_daily_report(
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
    async fn read_daily_report_rejects_bad_file_name() {
        let dir = tempdir().expect("tempdir");
        let bad = dir.path().join("README.md");
        fs::write(&bad, "x").expect("write");
        read_daily_report(
            bad.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        )
        .await
        .expect_err("must reject non-date name");
    }

    #[tokio::test]
    async fn read_daily_report_reads_valid_file() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("2026-07-10.md");
        fs::write(&file, "# Title\nbody").expect("write");
        let content = read_daily_report(
            file.to_string_lossy().to_string(),
            dir.path().to_string_lossy().to_string(),
        )
        .await
        .expect("ok");
        assert!(content.contains("# Title"));
    }
}
