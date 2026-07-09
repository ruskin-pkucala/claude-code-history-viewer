/**
 * Hook to check Claude Code's cleanupPeriodDays setting and warn the user
 * if old sessions may be automatically deleted.
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { api } from "@/services/api";

const WARN_THRESHOLD_DAYS = 60;

export function useCleanupPeriodWarning() {
  const shown = useRef(false);

  useEffect(() => {
    if (shown.current) return;

    (async () => {
      try {
        const days = await api<number>("get_cleanup_period_days");
        if (days <= WARN_THRESHOLD_DAYS) {
          shown.current = true;
          toast.warning(
            `Claude Code auto-deletes sessions older than ${days} days. ` +
              `Set cleanupPeriodDays to 365+ in ~/.claude/settings.json to preserve history.`,
            { duration: 15000 },
          );
        }
      } catch {
        // Silently ignore — non-critical check (e.g. non-Tauri environment)
      }
    })();
  }, []);
}
