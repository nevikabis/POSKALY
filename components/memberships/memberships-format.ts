/**
 * CG3 W3-T6: small formatters the membership screens share. Days are plain `YYYY-MM-DD` (the business's calendar day), shown
 * in the page's language without moving them across a time zone.
 */

export function formatDay(day: string | null, locale: string): string {
  if (!day) return "";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

const MS_DAY = 86_400_000;

/** Whole days from today (the browser's day) to a plan day; negative once past. */
export function daysUntil(day: string, now = new Date()): number {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(`${day}T00:00:00Z`).getTime() - today) / MS_DAY);
}

/** "in 6 months", "in 5 days", "3 days ago": a day relative to today, in the page's language. */
export function relativeDay(day: string, locale: string, now = new Date()): string {
  const days = daysUntil(day, now);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(days) >= 60) return formatter.format(Math.round(days / 30), "month");
  return formatter.format(days, "day");
}

/** The share of a package left, 0 to 100, for its 4px bar. */
export function leftPercent(left: number, total: number): number {
  return total > 0 ? Math.max(0, Math.min(100, Math.round((left / total) * 100))) : 0;
}

/** A decimal string off the wire as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
