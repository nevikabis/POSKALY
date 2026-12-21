import { addDays } from "@/lib/dates/business-time";
import { daysBetween, isWorkDay, weekStart } from "@/lib/hr/hr-time";
import type { TimeEntryStatus, WeekDay } from "@/lib/hr/hr-values";
import { earlyMinutes, isStaleOpenEntry, lateMinutes, matchShift } from "@/lib/hr/time-clock-rules";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * Attendance (docs/HRM_PLAN.md §4.4, P13–P15), pure: from someone's time
 * entries, published shifts, approved leave and holidays, what each day was
 * (present, late, early, absent, on leave, a holiday, off, outside a shift)
 * and how many minutes count, with daily and weekly overtime. The
 * timesheets, the HR reports and the pay run all read hours through this,
 * so the three show the same numbers.
 *
 * - Worked minutes = (out − in) − the breaks past the paid ones − an automatic
 *   break when none was taken (when that is switched on). Rounding (P13) is
 *   applied to the in and the out separately, only when hours are counted:
 *   the times stored stay exact, and lateness is read from them.
 * - An entry nobody clocked out of (`missing_out`, or open past "clock out
 *   missing after") counts no minutes until a manager fixes it (P12).
 * - Late is counted from the shift's start once past the grace; early, to the
 *   shift's end (P14). A day with a published shift, or a working day in a
 *   week the person has no shift at all, is expected; expected with no clock
 *   in, no approved leave and no holiday is absent. Without a roster that
 *   week, lateness is not counted.
 * - A night shift, and an entry matched to it, belong to the day it started on.
 * - Overtime (P15): past `dailyAfterHours` on a day; past `weeklyAfterHours`
 *   on the rest of the week (the daily overtime is not counted again). A week
 *   starts on Settings → HR "Week starts on"; its overtime belongs to the
 *   period its last day falls in, so a week cut by two pay periods is
 *   counted once. Only for someone who is paid overtime.
 *
 * Warnings come as `{ kind, params }`: a screen words each from its kind, so a
 * kind added later needs only its words.
 */

const MINUTE = 60_000;
/** A manual entry longer than this is refused: nobody works a day and a half in one go. */
export const MAX_ENTRY_HOURS = 24;
/** A time typed by hand may be this far ahead of now (a slow clock), no more. */
export const FUTURE_SKEW_MINUTES = 5;
/** What a manual change or entry must carry (P16). */
export const REASON_MAX = 500;

/** The part of Settings → HR attendance is counted by. */
export interface AttendanceRules {
  graceMinutes: number;
  roundingMinutes: number;
  paidBreakMinutes: number;
  autoBreak: { enabled: boolean; afterHours: number; minutes: number };
  missingClockOutHours: number;
  overtime: { dailyAfterHours: number | null; weeklyAfterHours: number | null };
  weekStartsOn: WeekDay;
}

export function attendanceRulesOf(hr: HrSettings): AttendanceRules {
  return {
    graceMinutes: hr.graceMinutes,
    roundingMinutes: hr.roundingMinutes,
    paidBreakMinutes: hr.paidBreakMinutes,
    autoBreak: { ...hr.autoBreak },
    missingClockOutHours: hr.missingClockOutHours,
    overtime: { dailyAfterHours: hr.overtime.dailyAfterHours, weeklyAfterHours: hr.overtime.weeklyAfterHours },
    weekStartsOn: hr.weekStartsOn,
  };
}

/** The first day entries must be read from for a period: its first week's start, for that week's overtime. */
export function attendanceLoadFrom(from: string, weekStartsOn: WeekDay): string {
  return weekStart(from, weekStartsOn);
}

/**
 * The monthly pay period `day` falls in, starting on `startDay` (1–28) of a
 * month (P24): what the timesheets open on.
 */
export function monthlyPeriodOf(day: string, startDay: number): { from: string; to: string } {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const startMonth = d >= startDay ? m : m - 1;
  const first = new Date(Date.UTC(y, startMonth - 1, startDay));
  const next = new Date(Date.UTC(y, startMonth, startDay));
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  return { from: iso(first), to: addDays(iso(next), -1) };
}

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface RuleBreak {
  startsAt: Date;
  endsAt: Date | null;
}

export interface RuleEntry {
  id: string;
  /** The day it started on, on its branch's clock. */
  day: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  status: TimeEntryStatus;
  breaks: readonly RuleBreak[];
  shiftId: string | null;
  unconfirmed: boolean;
  approved: boolean;
}

export interface RuleShift {
  id: string;
  day: string;
  startsAt: Date;
  endsAt: Date;
}

/** A day of approved leave; `half` when the leave takes only half of it. */
export interface RuleLeave {
  day: string;
  typeName: string;
  paid: boolean;
  half: boolean;
}

export interface RuleHoliday {
  day: string;
  name: string;
  paid: boolean;
}

export interface RulePerson {
  workDays: readonly number[];
  hireDate: string;
  endDate: string | null;
  overtimeEligible: boolean;
}

// ── One entry ────────────────────────────────────────────────────────────────

/** An instant rounded to the nearest `step` minutes (P13); every time zone's offset is a multiple of 15 minutes. */
export function roundToMinutes(instant: Date, step: number): Date {
  if (step <= 0) return instant;
  const size = step * MINUTE;
  return new Date(Math.round(instant.getTime() / size) * size);
}

/** Whether an open entry is past "clock out missing after" (P12): it counts as `missing_out`. */
export function isMissingOut(entry: Pick<RuleEntry, "status" | "clockInAt" | "day">, now: Date, today: string, rules: Pick<AttendanceRules, "missingClockOutHours">): boolean {
  if (entry.status === "missing_out") return true;
  return entry.status === "open" && isStaleOpenEntry(entry, now, today, rules.missingClockOutHours);
}

export interface EntryCount {
  entryId: string;
  /** Out − in after rounding; 0 until it is closed. */
  elapsedMinutes: number;
  breakMinutes: number;
  /** The breaks past the paid ones. */
  unpaidBreakMinutes: number;
  /** The break taken off because none was taken (P13). */
  autoBreakMinutes: number;
  workedMinutes: number;
  /** Closed: its minutes count. */
  closed: boolean;
}

/** The minutes one entry counts (see the file comment). */
export function countEntry(entry: Pick<RuleEntry, "id" | "clockInAt" | "clockOutAt" | "status" | "breaks">, rules: AttendanceRules): EntryCount {
  const empty = { entryId: entry.id, elapsedMinutes: 0, breakMinutes: 0, unpaidBreakMinutes: 0, autoBreakMinutes: 0, workedMinutes: 0, closed: false };
  if (entry.status !== "closed" || !entry.clockOutAt) return empty;
  const from = roundToMinutes(entry.clockInAt, rules.roundingMinutes).getTime();
  const to = roundToMinutes(entry.clockOutAt, rules.roundingMinutes).getTime();
  const elapsedMinutes = Math.max(0, Math.floor((to - from) / MINUTE));
  let breakMs = 0;
  for (const span of entry.breaks) {
    const end = span.endsAt ?? entry.clockOutAt;
    breakMs += Math.max(0, end.getTime() - span.startsAt.getTime());
  }
  const breakMinutes = Math.floor(breakMs / MINUTE);
  const unpaidBreakMinutes = Math.max(0, breakMinutes - rules.paidBreakMinutes);
  const autoBreakMinutes =
    rules.autoBreak.enabled && breakMinutes === 0 && elapsedMinutes > rules.autoBreak.afterHours * 60 ? rules.autoBreak.minutes : 0;
  const workedMinutes = Math.max(0, elapsedMinutes - unpaidBreakMinutes - autoBreakMinutes);
  return { entryId: entry.id, elapsedMinutes, breakMinutes, unpaidBreakMinutes, autoBreakMinutes, workedMinutes, closed: true };
}

// ── Warnings ────────────────────────────────────────────────────────────────

export const ATTENDANCE_WARNING_KINDS = [
  "missing_clock_out",
  "unconfirmed",
  "unapproved",
  "absent",
  "late",
  "early",
  "unscheduled",
  "missed_shift",
  "leave_conflict",
  "worked_on_leave",
  /** Still clocked in: an approval passes it over. */
  "still_open",
] as const;
export type AttendanceWarningKind = (typeof ATTENDANCE_WARNING_KINDS)[number];

export interface AttendanceWarning {
  kind: AttendanceWarningKind;
  params: Record<string, string | number>;
}

// ── One person's days ───────────────────────────────────────────────────────

export const DAY_STATUSES = ["present", "absent", "on_leave", "holiday", "off", "not_in", "upcoming", "not_employed"] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

export interface DayShift {
  id: string;
  startsAt: Date;
  endsAt: Date;
  lateMinutes: number;
  earlyMinutes: number;
  /** No entry belongs to it. */
  missed: boolean;
}

export interface DayResult {
  day: string;
  status: DayStatus;
  /** A day they were due to work: a published shift, or a working day in a week without any. */
  expected: boolean;
  /** Their week has published shifts. */
  rostered: boolean;
  shifts: DayShift[];
  entryIds: string[];
  workedMinutes: number;
  dailyOvertimeMinutes: number;
  /** Worked on a holiday (P22: the holiday multiplier). */
  holidayMinutes: number;
  /** Late past the grace, the day's shifts together. */
  lateMinutes: number;
  earlyMinutes: number;
  /** Worked with no shift that day (P14): counted, for a manager to look at. */
  unscheduled: boolean;
  leave: { typeName: string; paid: boolean; half: boolean } | null;
  holiday: { name: string; paid: boolean } | null;
  missingOut: number;
  unconfirmed: number;
  unapproved: number;
  /** Still clocked in. */
  open: boolean;
  warnings: AttendanceWarning[];
}

export interface WeekResult {
  weekStart: string;
  weekEnd: string;
  workedMinutes: number;
  dailyOvertimeMinutes: number;
  weeklyOvertimeMinutes: number;
}

export interface AttendanceTotals {
  workedMinutes: number;
  /** Worked less the overtime. */
  regularMinutes: number;
  overtimeMinutes: number;
  dailyOvertimeMinutes: number;
  weeklyOvertimeMinutes: number;
  holidayMinutes: number;
  presentDays: number;
  absentDays: number;
  leaveDays: number;
  lateDays: number;
  lateMinutes: number;
  earlyDays: number;
  unscheduledDays: number;
  entries: number;
  missingOut: number;
  unconfirmed: number;
  unapproved: number;
}

export interface AttendanceSummary {
  from: string;
  to: string;
  /** The days from `from` to `to`. */
  days: DayResult[];
  /** The weeks ending from `from` to `to`, whose overtime is this period's. */
  weeks: WeekResult[];
  /** Entries counted: those whose day falls in the period. */
  entries: Array<EntryCount & { day: string }>;
  totals: AttendanceTotals;
  warnings: AttendanceWarning[];
}

export interface SummarizeInput {
  from: string;
  to: string;
  /** Today and now, on the person's home branch's clock. */
  today: string;
  now: Date;
  person: RulePerson;
  /** From `attendanceLoadFrom(from)` to `to`: the first week's earlier days give its overtime. */
  entries: readonly RuleEntry[];
  shifts: readonly RuleShift[];
  leave: readonly RuleLeave[];
  holidays: readonly RuleHoliday[];
  rules: AttendanceRules;
  /**
   * Which entries count: every closed one (the timesheet, the reports), or
   * for pay only the closed ones confirmed and approved (P11, P16).
   */
  count?: "worked" | "payable";
}

function employedOn(day: string, person: RulePerson): boolean {
  return day >= person.hireDate && (!person.endDate || day <= person.endDate);
}

const iso = (date: Date) => date.toISOString();

/**
 * One person's attendance from `from` to `to` (see the file comment): each
 * day, the weeks whose overtime is this period's, the totals and the
 * warnings.
 */
export function summarizeAttendance(input: SummarizeInput): AttendanceSummary {
  const { person, rules, now, today } = input;
  const payable = input.count === "payable";
  const loadFrom = attendanceLoadFrom(input.from, rules.weekStartsOn);
  const overtimeOn = person.overtimeEligible;
  const dailyLimit = overtimeOn && rules.overtime.dailyAfterHours !== null ? rules.overtime.dailyAfterHours * 60 : null;
  const weeklyLimit = overtimeOn && rules.overtime.weeklyAfterHours !== null ? rules.overtime.weeklyAfterHours * 60 : null;

  const shiftById = new Map(input.shifts.map((shift) => [shift.id, shift]));
  const shiftsOn = new Map<string, RuleShift[]>();
  for (const shift of input.shifts) shiftsOn.set(shift.day, [...(shiftsOn.get(shift.day) ?? []), shift]);
  const leaveOn = new Map(input.leave.map((leave) => [leave.day, leave]));
  const holidayOn = new Map(input.holidays.map((holiday) => [holiday.day, holiday]));

  // An entry belongs to its shift's day when it was matched to one, else to the day it started.
  const entriesOn = new Map<string, RuleEntry[]>();
  for (const entry of input.entries) {
    const shift = entry.shiftId ? shiftById.get(entry.shiftId) : undefined;
    const day = shift?.day ?? entry.day;
    entriesOn.set(day, [...(entriesOn.get(day) ?? []), entry]);
  }
  const rosteredWeeks = new Set(input.shifts.map((shift) => weekStart(shift.day, rules.weekStartsOn)));

  const counts = new Map<string, EntryCount>();
  const countOf = (entry: RuleEntry): EntryCount => {
    let found = counts.get(entry.id);
    if (!found) {
      found = countEntry(entry, rules);
      if (found.closed && payable && (entry.unconfirmed || !entry.approved)) found = { ...found, workedMinutes: 0 };
      counts.set(entry.id, found);
    }
    return found;
  };

  const dayResult = (day: string): DayResult => {
    const entries = [...(entriesOn.get(day) ?? [])].sort((a, b) => a.clockInAt.getTime() - b.clockInAt.getTime());
    const shifts = [...(shiftsOn.get(day) ?? [])].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const rostered = rosteredWeeks.has(weekStart(day, rules.weekStartsOn));
    const leave = leaveOn.get(day) ?? null;
    const holiday = holidayOn.get(day) ?? null;
    const employed = employedOn(day, person);
    const expected = employed && (rostered ? shifts.length > 0 : isWorkDay(day, person.workDays));
    const warnings: AttendanceWarning[] = [];

    let workedMinutes = 0;
    let missingOut = 0;
    let unconfirmed = 0;
    let unapproved = 0;
    let open = false;
    for (const entry of entries) {
      workedMinutes += countOf(entry).workedMinutes;
      if (isMissingOut(entry, now, today, rules)) {
        missingOut += 1;
        warnings.push({ kind: "missing_clock_out", params: { day, entryId: entry.id, clockInAt: iso(entry.clockInAt) } });
      } else if (entry.status === "open") open = true;
      if (entry.unconfirmed) {
        unconfirmed += 1;
        warnings.push({ kind: "unconfirmed", params: { day, entryId: entry.id, clockInAt: iso(entry.clockInAt) } });
      }
      if (entry.status === "closed" && !entry.approved) unapproved += 1;
    }

    // Each shift and the entries that are its (by the clock's match, else by overlap).
    const dayShifts: DayShift[] = shifts.map((shift) => ({ id: shift.id, startsAt: shift.startsAt, endsAt: shift.endsAt, lateMinutes: 0, earlyMinutes: 0, missed: true }));
    const shiftEntries = new Map<string, RuleEntry[]>();
    for (const entry of entries) {
      const own = entry.shiftId && dayShifts.some((shift) => shift.id === entry.shiftId) ? entry.shiftId : matchShift(dayShifts, entry.clockInAt, entry.clockOutAt)?.id;
      if (own) shiftEntries.set(own, [...(shiftEntries.get(own) ?? []), entry]);
    }
    let lateTotal = 0;
    let earlyTotal = 0;
    for (const shift of dayShifts) {
      const own = shiftEntries.get(shift.id) ?? [];
      if (own.length === 0) continue;
      shift.missed = false;
      shift.lateMinutes = lateMinutes(shift.startsAt, own[0]!.clockInAt, rules.graceMinutes);
      const last = own[own.length - 1]!;
      if (last.status === "closed" && last.clockOutAt) shift.earlyMinutes = earlyMinutes(shift.endsAt, last.clockOutAt, rules.graceMinutes);
      lateTotal += shift.lateMinutes;
      earlyTotal += shift.earlyMinutes;
    }

    const worked = entries.length > 0;
    let status: DayStatus;
    if (!employed && !worked) status = "not_employed";
    else if (worked) status = "present";
    else if (leave) status = "on_leave";
    else if (holiday) status = "holiday";
    else if (!expected) status = "off";
    else if (day > today) status = "upcoming";
    else if (day === today) status = shifts.length > 0 && shifts.every((shift) => shift.endsAt.getTime() <= now.getTime()) ? "absent" : "not_in";
    else status = "absent";

    if (status === "absent") warnings.push({ kind: "absent", params: { day } });
    if (lateTotal > 0) warnings.push({ kind: "late", params: { day, minutes: lateTotal } });
    if (earlyTotal > 0) warnings.push({ kind: "early", params: { day, minutes: earlyTotal } });
    const unscheduled = worked && !expected && employed;
    if (unscheduled) warnings.push({ kind: "unscheduled", params: { day, minutes: workedMinutes } });
    if (worked) {
      for (const shift of dayShifts) {
        if (shift.missed && shift.endsAt.getTime() <= now.getTime()) warnings.push({ kind: "missed_shift", params: { day, startsAt: iso(shift.startsAt), endsAt: iso(shift.endsAt) } });
      }
    }
    if (leave && !leave.half && shifts.length > 0) warnings.push({ kind: "leave_conflict", params: { day, leaveType: leave.typeName } });
    if (leave && !leave.half && worked) warnings.push({ kind: "worked_on_leave", params: { day, leaveType: leave.typeName } });

    return {
      day,
      status,
      expected,
      rostered,
      shifts: dayShifts,
      entryIds: entries.map((entry) => entry.id),
      workedMinutes,
      dailyOvertimeMinutes: dailyLimit !== null ? Math.max(0, workedMinutes - dailyLimit) : 0,
      holidayMinutes: holiday ? workedMinutes : 0,
      // Without a roster that week there is no start to be late for (§4.4).
      lateMinutes: rostered ? lateTotal : 0,
      earlyMinutes: rostered ? earlyTotal : 0,
      unscheduled,
      leave: leave ? { typeName: leave.typeName, paid: leave.paid, half: leave.half } : null,
      holiday: holiday ? { name: holiday.name, paid: holiday.paid } : null,
      missingOut,
      unconfirmed,
      unapproved,
      open,
      warnings,
    };
  };

  const allDays = daysBetween(loadFrom, input.to).map(dayResult);
  const days = allDays.filter((day) => day.day >= input.from);

  // The weeks that end in the period carry their overtime into it.
  const weeks: WeekResult[] = [];
  for (let first = loadFrom; first <= input.to; first = addDays(first, 7)) {
    const last = addDays(first, 6);
    if (last < input.from || last > input.to) continue;
    const own = allDays.filter((day) => day.day >= first && day.day <= last);
    const workedMinutes = own.reduce((sum, day) => sum + day.workedMinutes, 0);
    const dailyOvertimeMinutes = own.reduce((sum, day) => sum + day.dailyOvertimeMinutes, 0);
    const regular = workedMinutes - dailyOvertimeMinutes;
    weeks.push({
      weekStart: first,
      weekEnd: last,
      workedMinutes,
      dailyOvertimeMinutes,
      weeklyOvertimeMinutes: weeklyLimit !== null ? Math.max(0, regular - weeklyLimit) : 0,
    });
  }

  const sum = (pick: (day: DayResult) => number) => days.reduce((total, day) => total + pick(day), 0);
  const workedMinutes = sum((day) => day.workedMinutes);
  const dailyOvertimeMinutes = sum((day) => day.dailyOvertimeMinutes);
  const weeklyOvertimeMinutes = weeks.reduce((total, week) => total + week.weeklyOvertimeMinutes, 0);
  const overtimeMinutes = dailyOvertimeMinutes + weeklyOvertimeMinutes;
  const entries = days.flatMap((day) => day.entryIds.map((id) => ({ ...counts.get(id)!, day: day.day })));
  const totals: AttendanceTotals = {
    workedMinutes,
    regularMinutes: Math.max(0, workedMinutes - overtimeMinutes),
    overtimeMinutes,
    dailyOvertimeMinutes,
    weeklyOvertimeMinutes,
    holidayMinutes: sum((day) => day.holidayMinutes),
    presentDays: days.filter((day) => day.status === "present").length,
    absentDays: days.filter((day) => day.status === "absent").length,
    leaveDays: days.filter((day) => day.status === "on_leave").length,
    lateDays: days.filter((day) => day.lateMinutes > 0).length,
    lateMinutes: sum((day) => day.lateMinutes),
    earlyDays: days.filter((day) => day.earlyMinutes > 0).length,
    unscheduledDays: days.filter((day) => day.unscheduled).length,
    entries: entries.length,
    missingOut: sum((day) => day.missingOut),
    unconfirmed: sum((day) => day.unconfirmed),
    unapproved: sum((day) => day.unapproved),
  };
  const warnings = days.flatMap((day) => day.warnings);
  if (totals.unapproved > 0) warnings.push({ kind: "unapproved", params: { count: totals.unapproved } });
  return { from: input.from, to: input.to, days, weeks, entries, totals, warnings };
}

// ── A time typed by hand ────────────────────────────────────────────────────

/** The last two are the timesheet service's: they need the person's file. */
export const ENTRY_PROBLEM_KINDS = [
  "out_before_in",
  "too_long",
  "in_future",
  "break_outside",
  "break_open",
  "break_overlap",
  "overlap",
  "not_employed",
  "not_their_branch",
] as const;
export type EntryProblemKind = (typeof ENTRY_PROBLEM_KINDS)[number];

export interface EntryProblem {
  kind: EntryProblemKind;
  params: Record<string, string | number>;
}

/** Another entry of the same person; `open` when still clocked in at the till. */
export interface OtherEntry {
  id: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  open: boolean;
}

/**
 * What stands in the way of a time entry typed or changed by hand (P16):
 * an out before the in, longer than `MAX_ENTRY_HOURS`, in the future, a break
 * outside the entry, left open in a closed entry or overlapping another, or
 * the entry overlapping another of the same person. An entry still open at
 * the till runs to now; one with its clock out missing takes no time.
 */
export function entryProblems(input: {
  clockInAt: Date;
  clockOutAt: Date | null;
  breaks: readonly RuleBreak[];
  others: readonly OtherEntry[];
  now: Date;
}): EntryProblem[] {
  const problems: EntryProblem[] = [];
  const { clockInAt, clockOutAt, now } = input;
  const latest = now.getTime() + FUTURE_SKEW_MINUTES * MINUTE;
  if (clockInAt.getTime() > latest || (clockOutAt && clockOutAt.getTime() > latest)) problems.push({ kind: "in_future", params: {} });
  if (clockOutAt && clockOutAt.getTime() < clockInAt.getTime()) problems.push({ kind: "out_before_in", params: {} });
  if (clockOutAt && clockOutAt.getTime() - clockInAt.getTime() > MAX_ENTRY_HOURS * 60 * MINUTE) problems.push({ kind: "too_long", params: { hours: MAX_ENTRY_HOURS } });

  const end = clockOutAt ?? now;
  const breaks = [...input.breaks].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  breaks.forEach((span, index) => {
    const position = index + 1;
    if (!span.endsAt && clockOutAt) problems.push({ kind: "break_open", params: { position } });
    const spanEnd = span.endsAt ?? end;
    if (span.startsAt.getTime() < clockInAt.getTime() || spanEnd.getTime() > end.getTime() || spanEnd.getTime() < span.startsAt.getTime()) {
      problems.push({ kind: "break_outside", params: { position } });
    }
    const next = breaks[index + 1];
    if (next && next.startsAt.getTime() < spanEnd.getTime()) problems.push({ kind: "break_overlap", params: { position } });
  });

  const from = clockInAt.getTime();
  const to = (clockOutAt ?? now).getTime();
  for (const other of input.others) {
    const otherFrom = other.clockInAt.getTime();
    const otherTo = other.clockOutAt ? other.clockOutAt.getTime() : other.open ? Number.POSITIVE_INFINITY : otherFrom;
    const touches = otherTo === otherFrom ? otherFrom >= from && otherFrom < Math.max(to, from + 1) : otherFrom < Math.max(to, from + 1) && otherTo > from;
    if (touches) {
      problems.push({ kind: "overlap", params: { entryId: other.id, clockInAt: iso(other.clockInAt), clockOutAt: other.clockOutAt ? iso(other.clockOutAt) : "" } });
    }
  }
  return problems;
}
