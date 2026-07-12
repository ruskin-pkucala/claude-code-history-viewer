/**
 * DailyStatsList Component
 *
 * Compact descending-by-date table of per-day stats shown below the heatmap on
 * the DailyReportViewer overview page. Reuses the same DailyStats shape the
 * heatmap consumes plus an optional git-commit map.
 *
 * One row per day that appears in `data` (i.e. days with AI activity). Days
 * with only git commits but no AI session are not listed here — the heatmap
 * already lights those up via the gitCommits map.
 */

import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DailyStats } from "../../../types";
import { formatNumber } from "../utils";

interface DailyStatsListProps {
  data: DailyStats[];
  /** Optional git-commit counts keyed by `YYYY-MM-DD`. Omitted by callers
   *  that don't have git data (the column is then hidden). */
  gitCommits?: Record<string, number>;
}

export const DailyStatsList: React.FC<DailyStatsListProps> = ({ data, gitCommits }) => {
  const { t } = useTranslation();
  const hasGitCommits = gitCommits != null;

  const rows = useMemo(
    () => [...data].sort((a, b) => b.date.localeCompare(a.date)),
    [data]
  );

  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground py-4 text-center">
        {t("session.dailyReport.overviewEmpty")}
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted-foreground border-b border-border/50">
            <th className="py-1.5 pr-3 font-medium font-mono">
              {t("analytics.tooltip.date")}
            </th>
            <th className="py-1.5 px-3 font-medium text-right">
              {t("analytics.tooltip.sessions")}
            </th>
            <th className="py-1.5 px-3 font-medium text-right">
              {t("analytics.tooltip.messages")}
            </th>
            <th className="py-1.5 px-3 font-medium text-right">
              {t("analytics.tooltip.tokens")}
            </th>
            {hasGitCommits && (
              <th className="py-1.5 pl-3 font-medium text-right">
                {t("analytics.tooltip.commits")}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((day) => (
            <tr
              key={day.date}
              className="border-b border-border/20 hover:bg-muted/30 transition-colors"
            >
              <td className="py-1.5 pr-3 font-mono text-foreground/90">{day.date}</td>
              <td className="py-1.5 px-3 text-right font-mono">{day.session_count}</td>
              <td className="py-1.5 px-3 text-right font-mono">{day.message_count}</td>
              <td className="py-1.5 px-3 text-right font-mono">
                {formatNumber(day.total_tokens)}
              </td>
              {hasGitCommits && (
                <td className="py-1.5 pl-3 text-right font-mono">
                  {gitCommits?.[day.date] ?? 0}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
