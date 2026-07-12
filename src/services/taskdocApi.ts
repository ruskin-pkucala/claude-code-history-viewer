/**
 * Taskdoc API Service
 *
 * Thin wrapper over the unified `api()` adapter for the two taskdoc Tauri
 * commands (`list_taskdocs`, `read_taskdoc`). Mirrors `dailyReportApi.ts`.
 *
 * Taskdocs are LLM-generated session summaries living at
 * `<project-root>/.planning/taskdocs/<slug>_<session-prefix>.taskdoc.md`.
 * The frontend finds the right file by matching the `session` field in the
 * frontmatter (parsed by the backend) against the selected session's id.
 */

import { api } from "@/services/api";

/** Metadata for one taskdoc file, returned by the backend. */
export interface TaskdocMeta {
  /** Full session UUID from frontmatter. Empty if frontmatter missing/malformed. */
  session: string;
  /** Project slug from frontmatter. */
  project: string;
  /** Original file name, e.g. `cchv_5ed9044c.taskdoc.md`. */
  fileName: string;
  /** File size in bytes. */
  sizeBytes: number;
  /** Frontmatter `generated:` date (e.g. `2026-07-12`). Empty if absent —
   *  frontend falls back to fileName sort and shows no relative time. */
  generatedAt: string;
}

/**
 * List all taskdoc files inside `dir`.
 * A missing/unconfigured directory resolves to an empty array (the backend
 * treats it as "no taskdoc yet", not an error).
 */
export async function listTaskdocs(dir: string): Promise<TaskdocMeta[]> {
  return api<TaskdocMeta[]>("list_taskdocs", { dir });
}

/**
 * Read the full markdown contents of a single taskdoc file.
 *
 * `filePath` and `dir` are both passed so the backend can confine reads to
 * the configured directory (canonicalize + starts_with).
 */
export async function readTaskdoc(filePath: string, dir: string): Promise<string> {
  return api<string>("read_taskdoc", { filePath, dir });
}
