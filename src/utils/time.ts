import i18n, { languageLocaleMap } from "../i18n";

// 현재 언어에 따른 로케일 반환
export const getLocale = (language: string): string => {
  return languageLocaleMap[language] || "en-US";
};

export const formatTime = (timestamp: string): string => {
  const date = new Date(timestamp);
  const currentLanguage = i18n.language || "en";
  const locale = getLocale(currentLanguage);

  return date.toLocaleString(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
};

export const formatTimeShort = (timestamp: string): string => {
  const date = new Date(timestamp);
  const currentLanguage = i18n.language || "en";
  const locale = getLocale(currentLanguage);

  return date.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
};

export const formatDateCompact = (timestamp: string): string => {
  const date = new Date(timestamp);
  const currentLanguage = i18n.language || "en";
  const locale = getLocale(currentLanguage);

  return date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/**
 * Compare whether two timestamps fall on the same calendar day.
 */
export const isSameDay = (a: string, b: string): boolean => {
  const dateA = new Date(a);
  const dateB = new Date(b);
  return (
    dateA.getFullYear() === dateB.getFullYear() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getDate() === dateB.getDate()
  );
};

/**
 * Format a timestamp as a date divider label.
 * Returns "Today", "Yesterday", or a full date like "Friday, June 27, 2025".
 */
export const formatDateDivider = (timestamp: string): string => {
  const date = new Date(timestamp);
  const now = new Date();
  const currentLanguage = i18n.language || "en";
  const locale = getLocale(currentLanguage);

  // Check today
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return i18n.t("time.today");
  }

  // Check yesterday
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return i18n.t("time.yesterday");
  }

  return date.toLocaleDateString(locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
};

export const formatDuration = (minutes: number): string => {
  if (minutes < 1) {
    return i18n.t("time.lessThanMinute");
  }

  const days = Math.floor(minutes / (60 * 24));
  const hours = Math.floor((minutes % (60 * 24)) / 60);
  const mins = Math.floor(minutes % 60);

  const parts: string[] = [];

  if (days > 0) {
    const unit = days === 1 ? i18n.t("time.day") : i18n.t("time.days");
    parts.push(`${days} ${unit}`);
  }

  if (hours > 0) {
    const unit = hours === 1 ? i18n.t("time.hour") : i18n.t("time.hours");
    parts.push(`${hours} ${unit}`);
  }

  if (mins > 0) {
    const unit = mins === 1 ? i18n.t("time.minute") : i18n.t("time.minutes");
    parts.push(`${mins} ${unit}`);
  }

  return parts.join(" ");
};

/**
 * Format a date string as a locale-aware relative time (e.g. "3 days ago",
 * "5 hours ago", "just now"). Used by the Task Board list to show how long
 * ago each taskdoc was generated.
 *
 * Input may be a bare date (`YYYY-MM-DD`) or a full ISO timestamp. Returns
 * empty string for unparseable/empty input so callers can conditionally render.
 *
 * lazy: 日级精度(不显示分钟级),taskdoc 是日期级生成,日级足够;
 * 升级触发:需要分钟级精度时改用 hours/minutes 分支。
 */
export const formatRelative = (dateInput: string): string => {
  if (!dateInput) return "";
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const diffMs = date.getTime() - now.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  // 同一天 → "刚刚"/"just now"(复用已有 common.time.justNow,5 语言齐全)
  if (diffDays === 0) {
    return i18n.t("common.time.justNow");
  }

  const currentLanguage = i18n.language || "en";
  const locale = getLocale(currentLanguage);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  return rtf.format(diffDays, "day");
};
