/**
 * DailyReportViewer Component
 *
 * Left column: list of `YYYY-MM-DD.md` report files (newest first).
 * Right column: markdown rendering of the selected report.
 *
 * Data source is read-only: the files are produced by an external "Hermes"
 * scheduled job. This component never writes, edits, or generates content.
 * An empty directory surfaces a "no reports yet" empty state rather than an
 * error.
 */

import { useEffect, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, CalendarDays, Loader2, AlertCircle } from "lucide-react";
import { OverlayScrollbarsComponent } from "overlayscrollbars-react";
import { useAppStore } from "@/store/useAppStore";
import { Markdown } from "@/components/common/Markdown";
import {
  listDailyReports,
  readDailyReport,
  type DailyReportMeta,
} from "@/services/dailyReportApi";
import { cn } from "@/lib/utils";

/**
 * Platform default for the daily-report directory. Overridden at runtime by
 * `userSettings.dailyReportDir` when set (see metadata.types.ts).
 *
 * lazy: This default targets the maintainer's Windows layout. Non-Windows
 * users must configure the path in settings once a settings UI exists; until
 * then they get the empty state. Upgrade trigger: add a settings input box
 * (see .planning/daily-report-viewer.md "配置" section).
 */
const DEFAULT_DAILY_REPORT_DIR =
  "E:\\SynologyDrive\\26年工作\\记录类\\每日日报";

type LoadState = "idle" | "loading" | "error";

export const DailyReportViewer: React.FC = () => {
  const { t } = useTranslation();
  const dailyReportDir = useAppStore(
    (s) => s.userMetadata.settings.dailyReportDir ?? DEFAULT_DAILY_REPORT_DIR
  );

  const [reports, setReports] = useState<DailyReportMeta[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [listState, setListState] = useState<LoadState>("idle");
  const [listError, setListError] = useState<string | null>(null);
  const [content, setContent] = useState<string>("");
  const [contentState, setContentState] = useState<LoadState>("idle");
  const [contentError, setContentError] = useState<string | null>(null);

  // Load the file list on mount or when the configured directory changes.
  useEffect(() => {
    let cancelled = false;
    setListState("loading");
    setListError(null);
    listDailyReports(dailyReportDir)
      .then((list) => {
        if (cancelled) return;
        setReports(list);
        // Default-select the newest report (backend already returns desc by date).
        const newest = list.length > 0 ? list[0] : null;
        setSelectedDate(newest ? newest.date : null);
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

  const selectedReport = reports.find((r) => r.date === selectedDate) ?? null;

  // Load file contents whenever the selection changes.
  useEffect(() => {
    if (!selectedReport) {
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
  }, [selectedReport, dailyReportDir]);

  const handleSelect = useCallback((date: string) => {
    setSelectedDate(date);
  }, []);

  const isEmpty = listState === "idle" && reports.length === 0;
  const hasListError = listState === "error";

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

      {/* Right column: markdown content */}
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
