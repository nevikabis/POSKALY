import { addDays, businessDay, dayEnd, dayStart, isValidTimeZone } from "@/lib/dates/business-time";
import type { WeekDay } from "@/lib/hr/hr-values";

/**
 * Time in HR (docs/HRM_PLAN.md §4.4): instants are stored as they are, so a
 * daylight-saving change needs nothing special; the day an instant belongs
 * to is read on its branch's clock (`locations.timezone`, else the
 * business's). A night shift or a time entry belongs to the day it started
 * on (P14). A week starts on Settings → HR "Week starts on" (P18).
 *
 * Pure and client-safe: the roster, the timesheets, the pay calculation and
 * the screens count days the same way. The branches' zones are read by
 * lib/hr/hr-time-server.ts.
 */

/** A branch's clock: its own zone when it has a valid one, else the business's. */
export function branchZone(branchZone: string | null | undefined, businessZone: string): string {
  return branchZone && isValidTimeZone(branchZone) ? branchZone : businessZone;
}

/** The HR day an instant falls on, on the given clock. */
export function hrDay(instant: Date, timeZone: string): string {
  return businessDay(instant, timeZone);
}

/** The first and last instant of an HR day. */
export function hrDayBounds(day: string, timeZone: string): { from: Date; to: Date } {
  return { from: dayStart(day, timeZone), to: dayEnd(day, timeZone) };
}

/** The day of the week of "YYYY-MM-DD", 0 = Sunday (the calendar's, no clock involved). */
export function weekDayOf(day: string): WeekDay {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() as WeekDay;
}

/** The first day of the week `day` is in, the week starting on `weekStartsOn`. */
export function weekStart(day: string, weekStartsOn: WeekDay): string {
  return addDays(day, -((weekDayOf(day) - weekStartsOn + 7) % 7));
}

/** The seven days of the week `day` is in. */
export function weekDays(day: string, weekStartsOn: WeekDay): string[] {
  const first = weekStart(day, weekStartsOn);
  return Array.from({ length: 7 }, (_, index) => addDays(first, index));
}

/** Every day from `from` to `to`, both included; none when `to` is before `from`. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Whether `day` is one of the working days given. */
export function isWorkDay(day: string, workDays: readonly number[]): boolean {
  return workDays.includes(weekDayOf(day));
}

/** A month's standard hours from a full-time week (P15, P23): weekly × 52 ÷ 12. */
export function monthlyStandardHours(weeklyHours: number): number {
  return (weeklyHours * 52) / 12;
}

/** A minute of the day (0–1439) on `day`, on the given clock, as an instant: where a shift template's times land. */
export function instantAtMinute(day: string, minute: number, timeZone: string): Date {
  // Midnight plus the minutes, then corrected by however far the wall clock
  // moved in between: a day with a daylight-saving change is 23 or 25 hours
  // long. A time the clock skipped (02:30 when 02:00 jumps to 03:00) keeps
  // the uncorrected instant, the same length of time after midnight.
  const guess = new Date(dayStart(day, timeZone).getTime() + minute * 60_000);
  let drift = wallMinute(guess, timeZone) - minute;
  if (drift > 720) drift -= 1440;
  if (drift < -720) drift += 1440;
  if (drift === 0) return guess;
  const corrected = new Date(guess.getTime() - drift * 60_000);
  return wallMinute(corrected, timeZone) === minute ? corrected : guess;
}

/** The minute of the day an instant shows on the given clock. */
function wallMinute(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return read("hour") * 60 + read("minute");
}
