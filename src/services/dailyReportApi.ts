/**
 * Daily Report API Service
 *
 * Thin wrapper over the unified `api()` adapter for the two daily-report
 * Tauri commands (`list_daily_reports`, `read_daily_report`). Mirrors the
 * shape of `analyticsApi.ts` so the view layer reads the same way.
 */

import { api } from "@/services/api";

/** Metadata for one daily-report file, returned by the backend. */
export interface DailyReportMeta {
  /** `YYYY-MM-DD` parsed from the file name. */
  date: string;
  /** Original file name, e.g. `2026-07-10.md`. */
  fileName: string;
  /** File size in bytes. */
  sizeBytes: number;
}

/**
 * List all daily-report files inside `dir`, newest date first.
 * A missing/unconfigured directory resolves to an empty array (the backend
 * treats it as "no reports yet", not an error).
 */
export async function listDailyReports(dir: string): Promise<DailyReportMeta[]> {
  return api<DailyReportMeta[]>("list_daily_reports", { dir });
}

/**
 * Read the full markdown contents of a single daily-report file.
 *
 * `filePath` and `dir` are both passed so the backend can confine reads to
 * the configured directory (canonicalize + starts_with).
 */
export async function readDailyReport(filePath: string, dir: string): Promise<string> {
  return api<string>("read_daily_report", { filePath, dir });
}
