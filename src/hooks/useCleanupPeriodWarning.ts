/**
 * Hook to check Claude Code's cleanupPeriodDays setting and warn the user
 * if old sessions may be automatically deleted.
 *
 * Warning fires only when the value is still Claude Code's default (30 days
 * or below) — i.e. the user has not yet raised it. Once a user sets
 * cleanupPeriodDays above 30, the warning stays silent automatically.
 *
 * A "don't remind me" escape hatch is also offered on the toast: clicking it
 * persists a localStorage flag so the warning never shows again regardless of
 * the setting value (for users who don't want to change their settings).
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { api } from "@/services/api";

/** Warn only while the value is at or below Claude Code's 30-day default. */
const WARN_THRESHOLD_DAYS = 30;
const DISMISS_KEY = "cchv:cleanupWarningDismissed";

function isDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    // localStorage can throw in private mode / sandboxed contexts.
    return false;
  }
}

function persistDismissed(): void {
  try {
    localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // Non-critical: worst case the warning reappears next launch.
  }
}

export function useCleanupPeriodWarning() {
  const shown = useRef(false);

  useEffect(() => {
    if (shown.current || isDismissed()) return;

    (async () => {
      try {
        const days = await api<number>("get_cleanup_period_days");
        if (days > WARN_THRESHOLD_DAYS) return;

        shown.current = true;
        toast.warning(
          `Claude Code auto-deletes sessions older than ${days} days. ` +
            `Set cleanupPeriodDays to 365+ in ~/.claude/settings.json to preserve history.`,
          {
            duration: 15000,
            action: {
              label: "Don't remind me",
              onClick: persistDismissed,
            },
          },
        );
      } catch {
        // Silently ignore — non-critical check (e.g. non-Tauri environment)
      }
    })();
  }, []);
}
