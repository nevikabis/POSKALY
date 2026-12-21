import { addDays, businessMinuteOfDay } from "@/lib/dates/business-time";
import { unavailableFor, type AvailabilityWindow } from "@/lib/hr/availability-rules";
import { instantAtMinute } from "@/lib/hr/hr-time";
import type { ShiftStatus } from "@/lib/hr/hr-values";

/**
 * The roster's rules (docs/HRM_PLAN.md §4.5, P17): where a shift's times
 * land, how long it is paid for, and what stands in the way of publishing a
 * week.
 *
 * A shift is two instants and the day it starts on, on its branch's clock. Its
 * times are typed as minutes of the day; an end at or before the start runs
 * into the next day (a night shift, P14). The instants come from the wall
 * clock of each day (`instantAtMinute`), so 22:00–06:00 across a
 * daylight-saving change is 7 or 9 hours, as the clock on the wall says.
 *
 * What a check finds comes back as `{ kind, params }` (§4.5): one person in
 * two places at once is `blocking` and stops a publish; everything else is a
 * `warning` shown beside the Publish button. The screen words each kind from
 * `hr.roster.issues.<kind>` and falls back to the issue's `message`, so a
 * later tab (W3-B's labour-law limits, P35) adds kinds here without touching
 * the dialog.
 *
 * Pure and client-safe.
 */

/** A minute of the day, 0–1439. */
export const MINUTES_PER_DAY = 1440;
/** The longest unpaid break a shift or a template can carry, as the tables' CHECK. */
export const MAX_BREAK_MINUTES = 720;
export const SHIFT_LABEL_MAX = 60;
export const SHIFT_NOTE_MAX = 500;
export const TEMPLATE_NAME_MAX = 60;

/** Where a shift typed as minutes of `day` starts and ends, on the given clock. */
export function shiftTimes(day: string, startMinute: number, endMinute: number, timeZone: string): { startsAt: Date; endsAt: Date } {
  const endDay = endMinute <= startMinute ? addDays(day, 1) : day;
  return { startsAt: instantAtMinute(day, startMinute, timeZone), endsAt: instantAtMinute(endDay, endMinute, timeZone) };
}

/** The minutes of the day a shift's instants show on its branch's clock: what the dialog, a copy and a print read. */
export function shiftMinutes(shift: { startsAt: Date | string; endsAt: Date | string }, timeZone: string): { startMinute: number; endMinute: number } {
  return { startMinute: businessMinuteOfDay(new Date(shift.startsAt), timeZone), endMinute: businessMinuteOfDay(new Date(shift.endsAt), timeZone) };
}

/** How long a shift typed as minutes runs on a plain day, before its break: 1–1439 minutes. */
export function typedLength(startMinute: number, endMinute: number): number {
  return (endMinute - startMinute + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

/**
 * When a shift's break starts, from the minute of the day typed for it (the shift's first day, or the next
 * day for a break after midnight of an overnight shift). null: no break placed (none typed, or no break minutes);
 * "outside": the break does not fit inside the shift.
 */
export function breakStartsAt(
  input: { day: string; startMinute: number; endMinute: number; breakMinutes: number; breakStartMinute?: number | null },
  timeZone: string,
): Date | null | "outside" {
  if (input.breakStartMinute === null || input.breakStartMinute === undefined || input.breakMinutes <= 0) return null;
  const offset = typedLength(input.startMinute, input.breakStartMinute);
  if (offset + input.breakMinutes > typedLength(input.startMinute, input.endMinute)) return "outside";
  return new Date(instantAtMinute(input.day, input.startMinute, timeZone).getTime() + offset * 60_000);
}

/** The minutes a shift is worked for: its length on the clock less its unpaid break, never below 0. */
export function paidMinutes(shift: { startsAt: Date | string; endsAt: Date | string; breakMinutes: number }): number {
  const length = Math.round((new Date(shift.endsAt).getTime() - new Date(shift.startsAt).getTime()) / 60_000);
  return Math.max(0, length - shift.breakMinutes);
}

export type ShiftTimesProblem = "same_time" | "break_too_long";

/**
 * What is wrong with a shift's typed times, or null: a start equal to the end
 * says nothing (no 24-hour shifts), and a break must leave time to work.
 */
export function shiftTimesProblem(input: { startMinute: number; endMinute: number; breakMinutes: number }): ShiftTimesProblem | null {
  if (input.startMinute === input.endMinute) return "same_time";
  if (input.breakMinutes >= typedLength(input.startMinute, input.endMinute)) return "break_too_long";
  return null;
}

/** "HH:MM" for a minute of the day. */
export function minuteText(minute: number): string {
  const safe = ((Math.round(minute) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

/** A minute of the day from "HH:MM", or null. */
export function parseMinute(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** "09:00–17:00" for a shift, on its branch's clock. */
export function shiftTimeText(shift: { startsAt: Date | string; endsAt: Date | string }, timeZone: string): string {
  const { startMinute, endMinute } = shiftMinutes(shift, timeZone);
  return `${minuteText(startMinute)}–${minuteText(endMinute)}`;
}

/** Whether two shifts share any moment; touching ends (one ends 16:00, the next starts 16:00) do not. */
export function shiftsOverlap(a: { startsAt: Date | string; endsAt: Date | string }, b: { startsAt: Date | string; endsAt: Date | string }): boolean {
  return new Date(a.startsAt).getTime() < new Date(b.endsAt).getTime() && new Date(b.startsAt).getTime() < new Date(a.endsAt).getTime();
}

// ---------------------------------------------------------------------------
// The check before a publish

/** One thing a check found, for the screen to word (`hr.roster.issues.<kind>`). */
export interface RosterIssue {
  kind: string;
  params: Record<string, string | number>;
  /** The same in English, for a kind the screen has no words for yet. */
  message: string;
  shiftId?: string;
  employeeId?: string;
  day?: string;
}

export interface RosterCheck {
  /** Stops a publish: someone in two places at once. */
  blocking: RosterIssue[];
  /** Shown, never stopping it: leave, a holiday, another branch, outside the employment. */
  warnings: RosterIssue[];
}

/** What the check knows of a shift. */
export interface CheckShift {
  _id: string;
  employeeId: string;
  locationId: string;
  day: string;
  startsAt: Date | string;
  endsAt: Date | string;
  status: ShiftStatus;
}

/** What the check knows of an employee. */
export interface CheckEmployee {
  name: string;
  homeLocationId: string;
  /** Their other branches. */
  locationIds: readonly string[];
  hireDate: string;
  endDate: string | null;
}

/** An approved leave request (P21). */
export interface CheckLeave {
  employeeId: string;
  fromDay: string;
  toDay: string;
  typeName: string;
}

/** A holiday (P22): for every branch (`locationId` null) or one. */
export interface CheckHoliday {
  day: string;
  name: string;
  locationId: string | null;
}

/** HRM2 (docs/HRM2_PLAN.md §4.16): an approved "cannot work" window of someone (lib/hr/availability-rules.ts). */
export interface CheckUnavailable extends AvailabilityWindow {
  employeeId: string;
}

export interface RosterCheckInput {
  /** The shifts being published or saved. */
  candidates: readonly CheckShift[];
  /** Every other shift of the same people that is not cancelled, at any branch; the candidates may be among them. */
  others: readonly CheckShift[];
  employees: ReadonlyMap<string, CheckEmployee>;
  leave: readonly CheckLeave[];
  holidays: readonly CheckHoliday[];
  /** Branch names by id, for the words. */
  branchNames: ReadonlyMap<string, string>;
  /** The clock of each branch, by id; the shifts' times are worded on it. */
  timeZones: ReadonlyMap<string, string>;
  /** The clock used for a branch missing from `timeZones`. */
  defaultTimeZone: string;
  /** HRM2 §4.16: the approved "cannot work" windows of these people; none while availability is off. */
  unavailable?: readonly CheckUnavailable[];
}

/** The kinds this file finds; W3-B adds the labour-law ones (P35); HRM2 W2-C adds `unavailable` (§4.16). */
export const ROSTER_ISSUE_KINDS = ["overlap", "on_leave", "holiday", "not_their_branch", "elsewhere_same_day", "not_employed", "unavailable"] as const;

function timeText(shift: CheckShift, input: RosterCheckInput): string {
  return shiftTimeText(shift, input.timeZones.get(shift.locationId) ?? input.defaultTimeZone);
}

/**
 * The issues of the given shifts (§4.5): an overlap with another of the
 * person's shifts blocks, at this branch or another, draft or published;
 * approved leave that day, a holiday at the branch, a branch that is not
 * theirs, another branch the same day and a day outside their employment are
 * warnings. Issues come in the candidates' order, each overlap once.
 */
export function checkShifts(input: RosterCheckInput): RosterCheck {
  const blocking: RosterIssue[] = [];
  const warnings: RosterIssue[] = [];
  const reported = new Set<string>();
  const candidates = input.candidates.filter((shift) => shift.status !== "cancelled");
  const pool = new Map<string, CheckShift>();
  for (const shift of [...input.others, ...candidates]) if (shift.status !== "cancelled") pool.set(shift._id, shift);

  for (const shift of candidates) {
    const person = input.employees.get(shift.employeeId);
    const employee = person?.name ?? "";
    const branch = input.branchNames.get(shift.locationId) ?? "";
    const base = { shiftId: shift._id, employeeId: shift.employeeId, day: shift.day };

    for (const other of pool.values()) {
      if (other._id === shift._id || other.employeeId !== shift.employeeId) continue;
      if (shiftsOverlap(shift, other)) {
        const pair = [shift._id, other._id].sort().join(":");
        if (reported.has(pair)) continue;
        reported.add(pair);
        const otherBranch = input.branchNames.get(other.locationId) ?? "";
        const params = { employee, day: shift.day, time: timeText(shift, input), otherDay: other.day, otherTime: timeText(other, input), otherBranch };
        blocking.push({
          kind: "overlap",
          params,
          message: `${employee} already has a shift ${params.otherTime} on ${params.otherDay} at ${otherBranch}, at the same time as ${params.time} on ${params.day}`,
          ...base,
        });
      } else if (other.locationId !== shift.locationId && other.day === shift.day) {
        const pair = `elsewhere:${[shift._id, other._id].sort().join(":")}`;
        if (reported.has(pair)) continue;
        reported.add(pair);
        const otherBranch = input.branchNames.get(other.locationId) ?? "";
        warnings.push({
          kind: "elsewhere_same_day",
          params: { employee, day: shift.day, otherBranch, otherTime: timeText(other, input) },
          message: `${employee} also works at ${otherBranch} on ${shift.day} (${timeText(other, input)})`,
          ...base,
        });
      }
    }

    const leave = input.leave.find((entry) => entry.employeeId === shift.employeeId && entry.fromDay <= shift.day && shift.day <= entry.toDay);
    if (leave) {
      warnings.push({
        kind: "on_leave",
        params: { employee, day: shift.day, leaveType: leave.typeName },
        message: `${employee} is on leave (${leave.typeName}) on ${shift.day}`,
        ...base,
      });
    }

    const holiday = input.holidays.find((entry) => entry.day === shift.day && (entry.locationId === null || entry.locationId === shift.locationId));
    if (holiday) {
      warnings.push({
        kind: "holiday",
        params: { employee, day: shift.day, holiday: holiday.name },
        message: `${shift.day} is a holiday (${holiday.name})`,
        ...base,
      });
    }

    if (person && person.homeLocationId !== shift.locationId && !person.locationIds.includes(shift.locationId)) {
      warnings.push({
        kind: "not_their_branch",
        params: { employee, day: shift.day, branch },
        message: `${employee} does not usually work at ${branch}`,
        ...base,
      });
    }

    if (person && (shift.day < person.hireDate || (person.endDate !== null && shift.day > person.endDate))) {
      warnings.push({
        kind: "not_employed",
        params: { employee, day: shift.day },
        message: `${employee} is not employed on ${shift.day}`,
        ...base,
      });
    }

    // HRM2 §4.16: a time they said they cannot work, a warning only.
    const own = input.unavailable?.filter((entry) => entry.employeeId === shift.employeeId) ?? [];
    if (own.length > 0 && unavailableFor(own, shift, input.timeZones.get(shift.locationId) ?? input.defaultTimeZone)) {
      const time = timeText(shift, input);
      warnings.push({
        kind: "unavailable",
        params: { employee, day: shift.day, time },
        message: `${employee} said they cannot work ${time} on ${shift.day}`,
        ...base,
      });
    }
  }
  return { blocking, warnings };
}

// ---------------------------------------------------------------------------
// Copying the week before

export type CopySkipReason = "ended" | "on_leave" | "exists";

/**
 * Why a shift of the week before is not copied to `day`, or null: the person
 * no longer works here by then, is on approved leave that day, or already has
 * a shift starting at the same moment (a second copy adds nothing).
 */
export function copySkipReason(input: {
  day: string;
  employee: Pick<CheckEmployee, "endDate"> & { status: "active" | "ended" };
  onLeave: boolean;
  exists: boolean;
}): CopySkipReason | null {
  if (input.employee.endDate !== null && input.employee.endDate < input.day) return "ended";
  if (input.employee.status === "ended" && input.employee.endDate === null) return "ended";
  if (input.onLeave) return "on_leave";
  if (input.exists) return "exists";
  return null;
}
