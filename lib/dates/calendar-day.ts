import { isDay } from "@/lib/dates/business-time";

/** Format a calendar day in the reader's locale without shifting it across time zones. */
export function formatCalendarDay(day: string | null | undefined, locale: string): string {
  if (!isDay(day)) return day ?? "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(day));
}
