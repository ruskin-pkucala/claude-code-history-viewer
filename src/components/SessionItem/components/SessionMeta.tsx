import React from "react";
import { Clock, Hash, Wrench, AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import {
  normalizeEntrypoint,
  ENTRYPOINT_BADGE_META,
} from "@/utils/entrypoint";
import type { SessionMetaProps } from "../types";

export const SessionMeta: React.FC<SessionMetaProps> = ({
  session,
  isSelected,
  formatTimeAgo,
}) => {
  const { t } = useTranslation();

  // Originating client badge (CLI / VS Code / Desktop). Unknown or missing
  // entrypoint values normalize to null and render nothing.
  const entrypointCategory = normalizeEntrypoint(session.entrypoint);
  const entrypointMeta = entrypointCategory
    ? ENTRYPOINT_BADGE_META[entrypointCategory]
    : null;

  return (
    <div className="flex min-w-0 items-center gap-2 ml-7 text-2xs">
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 whitespace-nowrap font-mono",
          isSelected ? "text-accent/80" : "text-muted-foreground"
        )}
      >
        <span title={t("session.item.lastModified")}>
          <Clock className="w-3 h-3" />
        </span>
        {/* lazy: 显示键与 SessionList 排序键对齐——优先真实会话时间(last_message_time),
            fallback 文件 mtime。否则文件被同步/迁移触碰 mtime 后,所有 session 显示时间
            坍缩到触碰时刻(如"昨天9:03"),让用户误以为排序失效。升级触发: 后端为空 session
            时 last_message_time fallback 到 Utc::now(),空 session 会显示"刚刚",可接受。 */}
        {formatTimeAgo(session.last_message_time || session.last_modified)}
      </span>
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 whitespace-nowrap font-mono",
          isSelected ? "text-accent/80" : "text-muted-foreground"
        )}
      >
        <span title={t("session.item.messageCount")}>
          <Hash className="w-3 h-3" />
        </span>
        {session.message_count}
      </span>
      {session.storage_type && (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap px-1 py-0.5 rounded font-medium uppercase",
            isSelected
              ? "text-accent/80 bg-accent/10"
              : "text-muted-foreground bg-muted/50"
          )}
        >
          {t(`session.item.storageType.${session.storage_type}`)}
        </span>
      )}
      {entrypointMeta && (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap px-1 py-0.5 rounded font-medium",
            isSelected ? "text-accent/80 bg-accent/10" : entrypointMeta.badgeClass
          )}
          title={t(entrypointMeta.i18nKey)}
        >
          {t(entrypointMeta.i18nKey)}
        </span>
      )}
      {session.has_tool_use && (
        <span title={t("session.item.containsToolUse")}>
          <Wrench
            className={cn(
              "w-3 h-3",
              isSelected ? "text-accent" : "text-accent/50"
            )}
          />
        </span>
      )}
      {session.has_errors && (
        <span title={t("session.item.containsErrors")}>
          <AlertTriangle className="w-3 h-3 text-destructive" />
        </span>
      )}
    </div>
  );
};
