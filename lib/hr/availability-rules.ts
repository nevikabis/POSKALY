import { addDays, businessMinuteOfDay } from "@/lib/dates/business-time";
import { weekDayOf } from "@/lib/hr/hr-time";
import type { AvailabilityKind, AvailabilityStatus } from "@/lib/hr/hr-values";

/**
 * Availability (docs/HRM2_PLAN.md §4.16): when someone cannot work, or would
 * rather, as `employee_availability` keeps it. Pure and client-safe: the
 * roster's check, the open shifts' eligibility, My work and the roster's
 * layer read a window the same way.
 *
 * - **When:** every `weekday` (0 = Sunday) or one `day`; all day (no minutes)
 *   or from `fromMinute` to `toMinute` of that day on the branch's clock. A
 *   window whose end is at or before its start runs into the next day, as a
 *   night shift does.
 * - **For how long:** from `fromDay` and until `toDay`, each optional.
 * - **What it does:** an approved "cannot work" window a shift touches is a
 *   yellow warning on the roster and in the publish check, never a refusal.
 *   A "prefer" window is shown only. A pending or refused one does nothing.
 */

export const MINUTES_IN_DAY = 1440;
export const AVAILABILITY_NOTE_MAX = 500;

export interface AvailabilityWindow {
  weekday: number | null;
  day: string | null;
  fromMinute: number | null;
  toMinute: number | null;
  fromDay: string | null;
  toDay: string | null;
}

export interface AvailabilityEntryLike extends AvailabilityWindow {
  kind: AvailabilityKind;
  status: AvailabilityStatus;
}

/** Whether a window is in force on `day`: its weekday or its one day, inside its from–until. */
export function windowAppliesOn(window: AvailabilityWindow, day: string): boolean {
  if (window.fromDay && day < window.fromDay) return false;
  if (window.toDay && day > window.toDay) return false;
  if (window.day !== null) return window.day === day;
  return window.weekday !== null && weekDayOf(day) === window.weekday;
}

/** The minutes a window covers on its own day, from that day's midnight: `[from, to)`, past 1440 when it runs into the next day. */
export function windowSpan(window: Pick<AvailabilityWindow, "fromMinute" | "toMinute">): { from: number; to: number } {
  if (window.fromMinute === null || window.toMinute === null) return { from: 0, to: MINUTES_IN_DAY };
  const to = window.toMinute <= window.fromMinute ? window.toMinute + MINUTES_IN_DAY : window.toMinute;
  return { from: window.fromMinute, to };
}

/**
 * The first window that a span of minutes touches, the span counted from
 * the midnight of `day` (a night shift past 1440). Windows of the day
 * before (a night window reaching in), the day itself and the day after are
 * all looked at. Touching ends do not count.
 */
export function windowTouching<T extends AvailabilityWindow>(windows: readonly T[], day: string, span: { from: number; to: number }): T | null {
  for (const window of windows) {
    for (const offset of [-1, 0, 1]) {
      const on = addDays(day, offset);
      if (!windowAppliesOn(window, on)) continue;
      const own = windowSpan(window);
      const from = own.from + offset * MINUTES_IN_DAY;
      const to = own.to + offset * MINUTES_IN_DAY;
      if (from < span.to && span.from < to) return window;
    }
  }
  return null;
}

/** A shift's minutes from the midnight of its day on the given clock: its end past 1440 when it runs into the next day. */
export function shiftSpan(shift: { startsAt: Date | string; endsAt: Date | string }, timeZone: string): { from: number; to: number } {
  const from = businessMinuteOfDay(new Date(shift.startsAt), timeZone);
  const length = Math.max(1, Math.round((new Date(shift.endsAt).getTime() - new Date(shift.startsAt).getTime()) / 60_000));
  return { from, to: from + length };
}

/** The approved "cannot work" window a shift touches, or null: the roster's yellow warning. */
export function unavailableFor<T extends AvailabilityWindow & { kind?: AvailabilityKind; status?: AvailabilityStatus }>(
  windows: readonly T[],
  shift: { day: string; startsAt: Date | string; endsAt: Date | string },
  timeZone: string,
): T | null {
  const live = windows.filter((window) => (window.kind ?? "unavailable") === "unavailable" && (window.status ?? "approved") === "approved");
  if (live.length === 0) return null;
  return windowTouching(live, shift.day, shiftSpan(shift, timeZone));
}

export type AvailabilityProblem = "when" | "weekday" | "minutes" | "days" | "same_time";

/**
 * What is wrong with a window typed in, or null: a weekday or a day (one of
 * them), minutes in pairs and inside the day, a start that differs from the
 * end, and an until that is not before the from.
 */
export function availabilityProblem(window: AvailabilityWindow): AvailabilityProblem | null {
  if ((window.weekday === null) === (window.day === null)) return "when";
  if (window.weekday !== null && (!Number.isInteger(window.weekday) || window.weekday < 0 || window.weekday > 6)) return "weekday";
  if ((window.fromMinute === null) !== (window.toMinute === null)) return "minutes";
  for (const minute of [window.fromMinute, window.toMinute]) {
    if (minute !== null && (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_IN_DAY)) return "minutes";
  }
  if (window.fromMinute !== null && window.fromMinute === window.toMinute) return "same_time";
  if (window.fromDay && window.toDay && window.toDay < window.fromDay) return "days";
  return null;
}

/** Whether a window still matters on or after `today`: its until is not past. */
export function windowCurrent(window: Pick<AvailabilityWindow, "day" | "toDay">, today: string): boolean {
  if (window.day !== null) return window.day >= today;
  return !window.toDay || window.toDay >= today;
}

/** The windows of these people in force on each of `days`, for the roster's cells. */
export function windowsByDay<T extends AvailabilityWindow & { employeeId: string }>(
  windows: readonly T[],
  days: readonly string[],
): Array<{ day: string; window: T }> {
  const found: Array<{ day: string; window: T }> = [];
  for (const day of days) for (const window of windows) if (windowAppliesOn(window, day)) found.push({ day, window });
  return found;
}
