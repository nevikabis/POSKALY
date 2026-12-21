import { addMonths, dayStart, monthDays } from "@/lib/dates/business-time";

/**
 * The business days the role dashboards read (role dashboards R2–R5):
 * today's first instant, this month so far and the month before, in the
 * business timezone.
 * Runtime-free.
 */

export function dayStartOf(clock: { today: string; timezone: string }): Date {
  return dayStart(clock.today, clock.timezone);
}

/** The month to date: its first business day to today. */
export function monthToDate(today: string): { from: string; to: string } {
  return { from: monthDays(today.slice(0, 7)).first, to: today };
}

/** The month before this one, whole: its first business day to its last. */
export function lastMonth(today: string): { from: string; to: string } {
  const { first, last } = monthDays(addMonths(today.slice(0, 7), -1));
  return { from: first, to: last };
}
