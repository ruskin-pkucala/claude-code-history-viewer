/**
 * DailyReportViewer Component
 *
 * Left column: an "Overview" entry at the top plus the list of `YYYY-MM-DD.md`
 * report files (newest first).
 * Right column: when Overview is selected, a GitHub-style activity heatmap
 * (global daily AI activity, hover for messages/sessions/tokens/commits) plus
 * a descending daily-stats table; when a date is selected, the markdown render
 * of that report.
 *
 * Data sources:
 * - Report files: read-only, produced by an external "Hermes" scheduled job.
 * - Overview heatmap: the global `get_global_stats_summary` (same source the
 *   AnalyticsDashboard global view uses) + `scan_git_commits` for the git
 *   commit column. Computed live, no Hermes dependency.
 *
 * An empty directory surfaces a "no reports yet" empty state rather than an error.
 */

import { useEffect, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, CalendarDays, BarChart3, Loader2, AlertCircle } from "lucide-react";
import { OverlayScrollbarsComponent } from "overlayscrollbars-react";
import { useAppStore } from "@/store/useAppStore";
import { Markdown } from "@/components/common/Markdown";
import {
  listDailyReports,
  readDailyReport,
  type DailyReportMeta,
} from "@/services/dailyReportApi";
import { fetchGitCommits } from "@/services/analyticsApi";
import { ActivityHeatmapComponent, DailyStatsList } from "@/components/AnalyticsDashboard/components";
import type { DailyStats } from "@/types";
import { cn } from "@/lib/utils";

/**
 * Platform default for the daily-report directory. Overridden at runtime by
 * `userSettings.dailyReportDir` when set (see metadata.types.ts).
 *
 * lazy: This default targets the maintainer's Windows layout. Non-Windows
 * users must configure the path in settings once a settings UI exists; until
 * then they get the empty state. Upgrade trigger: add a settings input box.
 */
const DEFAULT_DAILY_REPORT_DIR =
  "E:\\SynologyDrive\\26年工作\\记录类\\每日日报";

/** Sentinel selected-date value that means "show the overview page". */
const OVERVIEW = "__overview__";

/**
 * Derive the git-scan root from the daily-report directory.
 *
 * The default layout is `.../<workspace-root>/<category>/每日日报`, so the
 * workspace root (where all the user's git repos live) is the grandparent.
 * If the path is too shallow to have a grandparent, fall back to the parent
 * and finally to the dir itself — `scan_git_commits` tolerates a root with no
 * repos and returns an empty map rather than erroring.
 *
 * lazy: assumes the daily-report dir sits two levels under the workspace root.
 * If a user places their report dir elsewhere, override via a future setting
 * (`gitScanRoot`). Upgrade trigger: someone reports commits missing because
 * their repos live outside the derived root.
 */
function deriveGitScanRoot(dailyReportDir: string): string {
  const norm = dailyReportDir.replace(/\//g, "\\").replace(/\\+$/, "");
  const parts = norm.split("\\");
  if (parts.length >= 3) {
    // grandparent: drop the last two segments (e.g. "记录类" + "每日日报")
    return parts.slice(0, -2).join("\\");
  }
  if (parts.length === 2) return parts.slice(0, -1).join("\\") || norm;
  return norm;
}

/** Format a Date as `YYYY-MM-DD` in local time (for scan_git_commits bounds). */
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

type LoadState = "idle" | "loading" | "error";

export const DailyReportViewer: React.FC = () => {
  const { t } = useTranslation();
  const dailyReportDir = useAppStore(
    (s) => s.userMetadata.settings.dailyReportDir ?? DEFAULT_DAILY_REPORT_DIR
  );

  // Global stats come from the shared store slice so the overview page reuses
  // exactly what AnalyticsDashboard loads (same provider scope, same date range).
  const globalSummary = useAppStore((s) => s.globalSummary);
  const isLoadingGlobalStats = useAppStore((s) => s.isLoadingGlobalStats);
  const loadGlobalStats = useAppStore((s) => s.loadGlobalStats);
  const dateFilter = useAppStore((s) => s.dateFilter);

  const [reports, setReports] = useState<DailyReportMeta[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [listState, setListState] = useState<LoadState>("idle");
  const [listError, setListError] = useState<string | null>(null);
  const [content, setContent] = useState<string>("");
  const [contentState, setContentState] = useState<LoadState>("idle");
  const [contentError, setContentError] = useState<string | null>(null);

  // Git-commit counts for the overview, keyed by YYYY-MM-DD.
  const [overviewCommits, setOverviewCommits] = useState<Record<string, number>>({});
  const [overviewState, setOverviewState] = useState<LoadState>("idle");
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Load the file list on mount or when the configured directory changes.
  useEffect(() => {
    let cancelled = false;
    setListState("loading");
    setListError(null);
    listDailyReports(dailyReportDir)
      .then((list) => {
        if (cancelled) return;
        setReports(list);
        // Default to the overview page (not the newest report).
        setSelectedDate(OVERVIEW);
        setListState("idle");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setListError(message);
        setListState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [dailyReportDir]);

  // Load overview data (global stats + git commits) when the overview is selected.
  // Global stats are pulled from the store; git commits are fetched directly.
  useEffect(() => {
    if (selectedDate !== OVERVIEW) return;
    let cancelled = false;

    // Trigger the store load if no summary is cached yet. The store handles
    // dedupe/in-flight tracking, so calling it unconditionally is fine, but we
    // skip when already loading to avoid redundant churn.
    if (!globalSummary && !isLoadingGlobalStats) {
      loadGlobalStats().catch(() => {
        // Errors are surfaced via store error state / null globalSummary.
      });
    }

    setOverviewState("loading");
    setOverviewError(null);
    const startDate = dateFilter?.start != null ? toLocalDateStr(dateFilter.start) : undefined;
    const endDate = dateFilter?.end != null ? toLocalDateStr(dateFilter.end) : undefined;
    fetchGitCommits(deriveGitScanRoot(dailyReportDir), startDate, endDate)
      .then((counts) => {
        if (cancelled) return;
        setOverviewCommits(counts);
        setOverviewState("idle");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // Git scan failing is non-fatal — the heatmap still renders AI activity;
        // commits just stay 0. Surface a soft error message instead of crashing.
        setOverviewError(err instanceof Error ? err.message : String(err));
        setOverviewState("error");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, dailyReportDir, dateFilter?.start, dateFilter?.end]);

  const selectedReport = reports.find((r) => r.date === selectedDate) ?? null;

  // Load file contents whenever a real date is selected (skip the overview sentinel).
  useEffect(() => {
    if (selectedDate === OVERVIEW || !selectedReport) {
      setContent("");
      setContentState("idle");
      return;
    }
    let cancelled = false;
    setContentState("loading");
    setContentError(null);
    readDailyReport(
      `${dailyReportDir}${dailyReportDir.endsWith("\\") || dailyReportDir.endsWith("/") ? "" : "\\"}${selectedReport.fileName}`,
      dailyReportDir
    )
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        setContentState("idle");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setContentError(message);
        setContentState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedReport, selectedDate, dailyReportDir]);

  const handleSelect = useCallback((date: string) => {
    setSelectedDate(date);
  }, []);

  const isEmpty = listState === "idle" && reports.length === 0;
  const hasListError = listState === "error";
  const isOverview = selectedDate === OVERVIEW;

  const overviewDailyStats: DailyStats[] = globalSummary?.daily_stats ?? [];

  return (
    <div className="h-full flex">
      {/* Left column: date list */}
      <aside
        className="w-56 shrink-0 border-r border-border/50 bg-card/30 flex flex-col"
        aria-label={t("session.dailyReport.listAriaLabel")}
      >
        <div className="px-3 py-3 border-b border-border/50">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <CalendarDays className="w-3.5 h-3.5 text-accent" />
            {t("session.dailyReport.listTitle")}
          </div>
          <p className="text-2xs text-muted-foreground mt-0.5">
            {t("session.dailyReport.listSubtitle", { count: reports.length })}
          </p>
        </div>
        <OverlayScrollbarsComponent
          className="flex-1"
          options={{ scrollbars: { theme: "os-theme-custom", autoHide: "leave" } }}
        >
          {hasListError ? (
            <div className="p-3 text-2xs text-destructive flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{listError}</span>
            </div>
          ) : listState === "loading" ? (
            <div className="p-3 flex items-center gap-1.5 text-2xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {t("session.dailyReport.loading")}
            </div>
          ) : (
            <ul className="py-1">
              {/* Overview entry — always at the top, selected by default */}
              <li key={OVERVIEW}>
                <button
                  type="button"
                  onClick={() => handleSelect(OVERVIEW)}
                  aria-current={isOverview ? "true" : undefined}
                  className={cn(
                    "w-full text-left px-3 py-2 text-xs font-semibold transition-colors flex items-center gap-1.5 border-b border-border/30",
                    isOverview
                      ? "bg-accent/15 text-accent border-l-2 border-accent"
                      : "text-foreground hover:bg-muted/50 border-l-2 border-transparent"
                  )}
                >
                  <BarChart3 className="w-3 h-3 shrink-0" />
                  {t("session.dailyReport.overview")}
                </button>
              </li>
              {reports.map((report) => {
                const isActive = report.date === selectedDate;
                return (
                  <li key={report.date}>
                    <button
                      type="button"
                      onClick={() => handleSelect(report.date)}
                      aria-current={isActive ? "true" : undefined}
                      className={cn(
                        "w-full text-left px-3 py-2 text-xs font-mono transition-colors flex items-center gap-1.5",
                        isActive
                          ? "bg-accent/15 text-accent border-l-2 border-accent"
                          : "text-muted-foreground hover:text-foreground hover:bg-muted/50 border-l-2 border-transparent"
                      )}
                    >
                      <FileText className="w-3 h-3 shrink-0" />
                      {report.date}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </OverlayScrollbarsComponent>
      </aside>

      {/* Right column: overview or markdown content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {isEmpty ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center">
            <div className="w-16 h-16 rounded-2xl bg-muted/50 flex items-center justify-center mb-4">
              <CalendarDays className="w-8 h-8 text-muted-foreground/50" />
            </div>
            <p className="text-base font-medium text-foreground mb-1">
              {t("session.dailyReport.emptyTitle")}
            </p>
            <p className="text-sm text-muted-foreground max-w-sm">
              {t("session.dailyReport.emptyDescription")}
            </p>
            <p className="text-2xs text-muted-foreground/70 mt-3 font-mono break-all">
              {dailyReportDir}
            </p>
          </div>
        ) : isOverview ? (
          <OverlayScrollbarsComponent
            className="flex-1"
            options={{ scrollbars: { theme: "os-theme-custom", autoHide: "leave" } }}
          >
            <div className="p-3 md:p-6 space-y-6">
              <div>
                <h2 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-1.5">
                  <BarChart3 className="w-4 h-4 text-accent" />
                  {t("session.dailyReport.overview")}
                </h2>
                {overviewState === "loading" || isLoadingGlobalStats ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("session.dailyReport.loading")}
                  </div>
                ) : overviewDailyStats.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    {t("session.dailyReport.overviewEmpty")}
                  </p>
                ) : (
                  <ActivityHeatmapComponent
                    data={overviewDailyStats}
                    gitCommits={overviewCommits}
                    onDateClick={(date) => {
                      // Jump to that day's report if one exists; otherwise no-op.
                      if (reports.some((r) => r.date === date)) {
                        handleSelect(date);
                      }
                    }}
                  />
                )}
                {overviewState === "error" && overviewError && (
                  <p className="text-2xs text-muted-foreground/70 mt-2">
                    {t("session.dailyReport.overviewCommitsError")}: {overviewError}
                  </p>
                )}
              </div>
              {overviewDailyStats.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-foreground/80 mb-2">
                    {t("session.dailyReport.overviewTableTitle")}
                  </h3>
                  <DailyStatsList data={overviewDailyStats} gitCommits={overviewCommits} />
                </div>
              )}
            </div>
          </OverlayScrollbarsComponent>
        ) : contentState === "error" ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center">
            <AlertCircle className="w-8 h-8 text-destructive mb-3" />
            <p className="text-sm font-medium text-foreground mb-1">
              {t("session.dailyReport.loadErrorTitle")}
            </p>
            <p className="text-xs text-muted-foreground">{contentError}</p>
          </div>
        ) : (
          <OverlayScrollbarsComponent
            className="flex-1"
            options={{ scrollbars: { theme: "os-theme-custom", autoHide: "leave" } }}
          >
            <div className="p-3 md:p-6">
              {contentState === "loading" ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("session.dailyReport.loading")}
                </div>
              ) : (
                <Markdown>{content}</Markdown>
              )}
            </div>
          </OverlayScrollbarsComponent>
        )}
      </div>
    </div>
  );
};
