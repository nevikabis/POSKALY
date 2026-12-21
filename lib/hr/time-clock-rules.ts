/**
 * The time clock's rules (docs/HRM_PLAN.md §4.3, P11–P14), pure: where
 * someone stands (out, in, on a break), what they may do from there, which
 * published shift a clock event belongs to, how late or early it was, and
 * whether a time a till sent while offline can be taken.
 *
 * `recordClockEvent` (lib/hr/time-clock.ts) is the only writer of time
 * entries from the till and runs every event through these; the till's panel
 * reads the same to offer the right buttons, online and offline.
 */

/** What someone does at the clock. */
export const CLOCK_ACTIONS = ["clock_in", "break_start", "break_end", "clock_out"] as const;
export type ClockAction = (typeof CLOCK_ACTIONS)[number];

/** Where someone stands: not at work, at work, or at work on a break. */
export type ClockState = "out" | "in" | "break";

/** What an action does to the entry, in order. */
export type ClockStep = "open_entry" | "start_break" | "end_break" | "close_entry";

/** How far ahead of a clock in its shift is looked for (a shift is matched again on the way out). */
export const CLOCK_IN_LOOKAHEAD_MINUTES = 240;
/** An offline time older than this is not taken by itself: a person looks at it (P11). */
export const OFFLINE_MAX_AGE_HOURS = 72;
/** A device clock may run this far ahead of the server's before its time is refused as "in the future". */
export const OFFLINE_FUTURE_SKEW_MINUTES = 5;

const MINUTE = 60_000;

/** The actions open from a state. */
export function actionsFor(state: ClockState): ClockAction[] {
  if (state === "out") return ["clock_in"];
  if (state === "in") return ["break_start", "clock_out"];
  return ["break_end", "clock_out"];
}

/**
 * What an action does from a state, or null when it cannot be done there.
 * Clocking out from a break ends the break first (§4.3 step 4).
 */
export function stepsFor(state: ClockState, action: ClockAction): ClockStep[] | null {
  if (state === "out") return action === "clock_in" ? ["open_entry"] : null;
  if (state === "in") {
    if (action === "break_start") return ["start_break"];
    if (action === "clock_out") return ["close_entry"];
    return null;
  }
  if (action === "break_end") return ["end_break"];
  if (action === "clock_out") return ["end_break", "close_entry"];
  return null;
}

/** The state an action leaves someone in. */
export function stateAfter(action: ClockAction): ClockState {
  if (action === "clock_in" || action === "break_end") return "in";
  if (action === "break_start") return "break";
  return "out";
}

/**
 * An open entry nobody clocked out of (P12): it started on an earlier day
 * (on its branch's clock) or has been open `missingAfterHours` or longer. It
 * turns `missing_out` and counts as "out": posify never makes up the time.
 */
export function isStaleOpenEntry(
  entry: { clockInAt: Date; day: string },
  at: Date,
  today: string,
  missingAfterHours: number,
): boolean {
  return entry.day < today || at.getTime() - entry.clockInAt.getTime() >= missingAfterHours * 60 * MINUTE;
}

/** Where someone stands from their open entry (null: none) and its open break, when there is one. */
export function clockStateOf(open: { onBreak: boolean } | null): ClockState {
  if (!open) return "out";
  return open.onBreak ? "break" : "in";
}

/** The minutes two spans share. */
function overlapMinutes(a: { from: number; to: number }, b: { from: number; to: number }): number {
  return Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from)) / MINUTE;
}

/**
 * The published shift a time entry belongs to (§4.3 step 6): the one it
 * shares the most time with, the earlier on a tie; none when it shares none
 * ("outside a shift", P14). An entry still open is matched on the next
 * `CLOCK_IN_LOOKAHEAD_MINUTES` after its clock in, so a late arrival keeps its
 * shift rather than the next one; its clock out matches it again on the real
 * span.
 */
export function matchShift<T extends { id: string; startsAt: Date; endsAt: Date }>(
  shifts: readonly T[],
  clockInAt: Date,
  clockOutAt: Date | null,
): T | null {
  const from = clockInAt.getTime();
  const span = { from, to: clockOutAt ? Math.max(from, clockOutAt.getTime()) : from + CLOCK_IN_LOOKAHEAD_MINUTES * MINUTE };
  let best: T | null = null;
  let bestOverlap = 0;
  for (const shift of shifts) {
    const overlap = overlapMinutes(span, { from: shift.startsAt.getTime(), to: shift.endsAt.getTime() });
    if (overlap <= 0) continue;
    if (overlap > bestOverlap || (overlap === bestOverlap && best && shift.startsAt.getTime() < best.startsAt.getTime())) {
      best = shift;
      bestOverlap = overlap;
    }
  }
  return best;
}

/**
 * Minutes late (P14): none within the grace, else counted from the shift's
 * start, not from the end of the grace.
 */
export function lateMinutes(shiftStart: Date, clockInAt: Date, graceMinutes: number): number {
  const late = Math.floor((clockInAt.getTime() - shiftStart.getTime()) / MINUTE);
  return late > graceMinutes ? late : 0;
}

/** Minutes left before the shift's end (P14): none within the grace. */
export function earlyMinutes(shiftEnd: Date, clockOutAt: Date, graceMinutes: number): number {
  const early = Math.floor((shiftEnd.getTime() - clockOutAt.getTime()) / MINUTE);
  return early > graceMinutes ? early : 0;
}

/** The minutes of the breaks taken, an open one counted up to `until`. */
export function breakMinutesOf(breaks: ReadonlyArray<{ startsAt: Date; endsAt: Date | null }>, until: Date): number {
  let total = 0;
  for (const span of breaks) total += Math.max(0, (span.endsAt ?? until).getTime() - span.startsAt.getTime());
  return Math.floor(total / MINUTE);
}

/**
 * The minutes worked between a clock in and a clock out, less the breaks past
 * the paid ones (P13), for the message at the till. The timesheet's own count
 * (rounding, automatic breaks, overtime) is lib/hr/attendance-rules.ts's.
 */
export function workedMinutesOf(
  clockInAt: Date,
  clockOutAt: Date,
  breaks: ReadonlyArray<{ startsAt: Date; endsAt: Date | null }>,
  paidBreakMinutes: number,
): number {
  const elapsed = Math.floor(Math.max(0, clockOutAt.getTime() - clockInAt.getTime()) / MINUTE);
  const unpaid = Math.max(0, breakMinutesOf(breaks, clockOutAt) - paidBreakMinutes);
  return Math.max(0, elapsed - unpaid);
}

/**
 * Why a time a till took offline cannot be taken by itself, or null (P11):
 * older than `OFFLINE_MAX_AGE_HOURS`, or ahead of the server's clock by more
 * than the skew allowed. Refused, it waits on the till for a person to look.
 */
export function offlineTimeProblem(at: Date, now: Date): "too_old" | "in_future" | null {
  if (Number.isNaN(at.getTime())) return "too_old";
  if (at.getTime() > now.getTime() + OFFLINE_FUTURE_SKEW_MINUTES * MINUTE) return "in_future";
  if (now.getTime() - at.getTime() > OFFLINE_MAX_AGE_HOURS * 60 * MINUTE) return "too_old";
  return null;
}

// ── What the clock's API answers (client-safe shapes) ────────────────────────

/** One person on the till's clock list (`GET /api/hr/clock`). */
export interface ClockListPerson {
  id: string;
  name: string;
  code: string;
  state: ClockState;
  /** Since when: the clock in, or the break's start; null when out. */
  since: string | null;
  /** Today's published shift at this branch, the first when there are two. */
  shift: { startsAt: string; endsAt: string } | null;
  /** Whether they have a PIN to clock with (a login's register PIN, or their own). */
  hasPin: boolean;
}

/** The till's clock list: its branch's people, and the branch's clock to show times on. */
export interface ClockList {
  locationId: string;
  timeZone: string;
  people: ClockListPerson[];
}

/** An offline entry still to confirm, as the till offers it. */
export interface UnconfirmedEntry {
  id: string;
  day: string;
  clockInAt: string;
  clockOutAt: string | null;
}

/** The answer to one clock event (`POST /api/hr/clock`). */
export interface ClockEventResult {
  employee: { id: string; name: string; code: string };
  action: ClockAction;
  /** When it happened: now, or the device's time for an offline event. */
  at: string;
  /** Where the person stands after it. */
  state: ClockState;
  entryId: string;
  unconfirmed: boolean;
  /** The published shift the entry matched. */
  shift: { startsAt: string; endsAt: string } | null;
  /** On a clock in: minutes late past the grace (P14). */
  lateMinutes?: number;
  /** On a clock out: minutes before the shift's end past the grace, and the minutes worked. */
  earlyMinutes?: number;
  workedMinutes?: number;
  /** Online only: this person's offline entries still to confirm (P11). */
  toConfirm: UnconfirmedEntry[];
  /** The same request key came again: this is the first answer. */
  replayed?: boolean;
}

/** The till's operator on the clock (`GET /api/hr/clock/me`), for the reminders. */
export interface OwnClockState {
  employeeId: string;
  name: string;
  state: ClockState;
  shift: { startsAt: string; endsAt: string } | null;
}
