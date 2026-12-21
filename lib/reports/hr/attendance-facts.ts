import { addDays } from "@/lib/dates/business-time";
import { daysBetween, isWorkDay, weekStart } from "@/lib/hr/hr-time";
import type { WeekDay } from "@/lib/hr/hr-values";
import { breakMinutesOf, earlyMinutes, lateMinutes, matchShift } from "@/lib/hr/time-clock-rules";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * Attendance as the HR reports and the dashboard read it (docs/HRM_PLAN.md
 * §4.4, P13–P15), pure: each person's days in a period — expected or not,
 * present, late, early, absent, on leave, on a holiday — the minutes worked
 * and the overtime.
 *
 * W2-A writes lib/hr/attendance-rules.ts at the same time, the one count the
 * timesheets and the pay run read. These reports take the same rules from
 * this small file until the merge (M2) points them at W2-A's, and
 * tests/hr-reports.pg.test.ts proves the figures of §4.4 either way:
 *
 *   shift 09:00–17:00, grace 5, breaks unpaid
 *     in 09:04, out 17:02, break 13:00–13:40 → on time · worked 7:18
 *     in 09:25                              → late 25 minutes (from the start)
 *     out 16:40                             → left early 20 minutes
 *     a shift, no clock in, no leave, no holiday → absent
 *     a shift and approved leave            → on leave
 *   overtime after 8 hours a day and 48 a week, Mon–Sat 9 hours a day
 *     → 6 hours of daily overtime, 48 ordinary hours, no weekly overtime
 */

/** The rules the count reads (Settings → HR). */
export type AttendanceRules = Pick<HrSettings, "weekStartsOn" | "graceMinutes" | "roundingMinutes" | "paidBreakMinutes" | "autoBreak" | "overtime">;

export interface AttendancePerson {
  id: string;
  homeLocationId: string;
  workDays: readonly number[];
  hireDate: string;
  endDate: string | null;
  overtimeEligible: boolean;
  /** Their business day now, on their home branch's clock. */
  today: string;
  /** Whether a day without a roster is expected of them here (their home branch is read). */
  expectedHere: boolean;
}

export interface AttendanceBreak {
  startsAt: Date;
  endsAt: Date | null;
}

export interface AttendanceEntry {
  id: string;
  employeeId: string;
  locationId: string;
  day: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  status: "open" | "closed" | "missing_out";
  shiftId: string | null;
  breaks: readonly AttendanceBreak[];
}

export interface AttendanceShift {
  id: string;
  employeeId: string;
  locationId: string;
  day: string;
  startsAt: Date;
  endsAt: Date;
  breakMinutes: number;
}

/** An approved leave request. */
export interface AttendanceLeave {
  employeeId: string;
  fromDay: string;
  toDay: string;
}

export type AttendanceStatus = "present" | "absent" | "leave" | "holiday" | "off" | "pending";

export interface AttendanceDay {
  employeeId: string;
  day: string;
  /** Where the day was: its shift's branch, else its first entry's, else the home branch. */
  locationId: string;
  /** A published shift, a working day of a week without a roster, or nothing expected. */
  expected: "shift" | "work_day" | null;
  status: AttendanceStatus;
  shifts: number;
  /** The shifts' length less their breaks. */
  scheduledMinutes: number;
  firstShiftStart: Date | null;
  lastShiftEnd: Date | null;
  lateMinutes: number;
  earlyMinutes: number;
  workedMinutes: number;
  /** Worked with no shift to match, in a week the roster is used. */
  outsideMinutes: number;
  dailyOvertimeMinutes: number;
  entries: number;
  missingOut: number;
  onHoliday: boolean;
}

export interface AttendanceWeek {
  employeeId: string;
  weekStart: string;
  weekEnd: string;
  workedMinutes: number;
  dailyOvertimeMinutes: number;
  /** Past the weekly threshold, the daily overtime not counted twice. */
  weeklyOvertimeMinutes: number;
}

const MINUTE = 60_000;

/** An instant rounded to the nearest `minutes` (P13); 0 leaves it as it is. */
export function roundToMinutes(instant: Date, minutes: number): Date {
  if (minutes <= 0) return instant;
  const step = minutes * MINUTE;
  return new Date(Math.round(instant.getTime() / step) * step);
}

/**
 * The minutes an entry counts (§4.4): clock out less clock in, each rounded
 * on its own (P13), less the breaks past the paid ones, less the automatic
 * break when none was taken on a long one. An entry still open or with its
 * clock out missing counts nothing (P12): posify never makes the time up.
 */
export function entryWorkedMinutes(entry: Pick<AttendanceEntry, "clockInAt" | "clockOutAt" | "status" | "breaks">, rules: Pick<AttendanceRules, "roundingMinutes" | "paidBreakMinutes" | "autoBreak">): number {
  if (entry.status !== "closed" || !entry.clockOutAt) return 0;
  const from = roundToMinutes(entry.clockInAt, rules.roundingMinutes);
  const to = roundToMinutes(entry.clockOutAt, rules.roundingMinutes);
  const elapsed = Math.floor(Math.max(0, to.getTime() - from.getTime()) / MINUTE);
  let unpaid = Math.max(0, breakMinutesOf(entry.breaks, entry.clockOutAt) - rules.paidBreakMinutes);
  if (rules.autoBreak.enabled && entry.breaks.length === 0 && elapsed > rules.autoBreak.afterHours * 60) unpaid += rules.autoBreak.minutes;
  return Math.max(0, elapsed - unpaid);
}

/** A shift's paid length: its span less its break. */
export function shiftMinutes(shift: Pick<AttendanceShift, "startsAt" | "endsAt" | "breakMinutes">): number {
  return Math.max(0, Math.floor((shift.endsAt.getTime() - shift.startsAt.getTime()) / MINUTE) - shift.breakMinutes);
}

const byKey = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(key(item));
    if (list) list.push(item);
    else map.set(key(item), [item]);
  }
  return map;
};

export interface AttendanceInput {
  from: string;
  to: string;
  now: Date;
  rules: AttendanceRules;
  people: readonly AttendancePerson[];
  /** From the first day of `from`'s week, so the weekly overtime of a week begun before the period counts its first days. */
  entries: readonly AttendanceEntry[];
  /** Published shifts, from `from`'s week to `to`'s. */
  shifts: readonly AttendanceShift[];
  leave: readonly AttendanceLeave[];
  /** The holidays that count for each person (their home branch's and every branch's), by person. */
  holidays: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Each person's days from `from` to `to` (within their employment), and the
 * weeks that end in the period with their weekly overtime (§4.4: a week
 * across two periods belongs to the one its last day is in).
 */
export function attendanceOf(input: AttendanceInput): { days: AttendanceDay[]; weeks: AttendanceWeek[] } {
  const { rules } = input;
  const weekStartsOn = rules.weekStartsOn as WeekDay;
  const entriesOf = byKey(input.entries, (entry) => `${entry.employeeId}|${entry.day}`);
  const shiftsOf = byKey(input.shifts, (shift) => `${shift.employeeId}|${shift.day}`);
  const rosterWeeks = new Set(input.shifts.map((shift) => `${shift.employeeId}|${weekStart(shift.day, weekStartsOn)}`));
  const leaveOf = byKey(input.leave, (leave) => leave.employeeId);
  const dailyAfter = rules.overtime.dailyAfterHours;
  const weeklyAfter = rules.overtime.weeklyAfterHours;
  const days: AttendanceDay[] = [];
  const weeks: AttendanceWeek[] = [];
  const firstWeek = weekStart(input.from, weekStartsOn);

  for (const person of input.people) {
    const holidays = input.holidays.get(person.id) ?? new Set<string>();
    const leave = leaveOf.get(person.id) ?? [];
    const overtime = person.overtimeEligible;
    let week: AttendanceWeek | null = null;
    let weekRegular = 0;
    const closeWeek = () => {
      if (!week) return;
      week.weeklyOvertimeMinutes = overtime && weeklyAfter !== null ? Math.max(0, weekRegular - weeklyAfter * 60) : 0;
      if (week.weekEnd >= input.from && week.weekEnd <= input.to) weeks.push(week);
      week = null;
      weekRegular = 0;
    };
    for (const day of daysBetween(firstWeek, input.to)) {
      const start = weekStart(day, weekStartsOn);
      if (!week || week.weekStart !== start) {
        closeWeek();
        week = { employeeId: person.id, weekStart: start, weekEnd: addDays(start, 6), workedMinutes: 0, dailyOvertimeMinutes: 0, weeklyOvertimeMinutes: 0 };
      }
      const employed = day >= person.hireDate && (!person.endDate || day <= person.endDate);
      if (!employed) continue;
      const entries = entriesOf.get(`${person.id}|${day}`) ?? [];
      const shifts = shiftsOf.get(`${person.id}|${day}`) ?? [];
      const rosterWeek = rosterWeeks.has(`${person.id}|${start}`);
      const onHoliday = holidays.has(day);
      const onLeave = leave.some((request) => request.fromDay <= day && request.toDay >= day);
      const expected: AttendanceDay["expected"] =
        shifts.length > 0 ? "shift" : !rosterWeek && person.expectedHere && isWorkDay(day, person.workDays) && !onHoliday ? "work_day" : null;

      // Each entry's minutes, and the shift it belongs to (the one it was matched to, else the best overlap).
      let worked = 0;
      let outside = 0;
      const matched = new Map<string, { firstIn: Date; lastOut: Date | null; open: boolean }>();
      for (const entry of entries) {
        const minutes = entryWorkedMinutes(entry, rules);
        worked += minutes;
        const shift = shifts.find((candidate) => candidate.id === entry.shiftId) ?? matchShift(shifts, entry.clockInAt, entry.clockOutAt);
        if (!shift) {
          if (rosterWeek) outside += minutes;
          continue;
        }
        const seen = matched.get(shift.id);
        const out = entry.status === "closed" ? entry.clockOutAt : null;
        if (!seen) matched.set(shift.id, { firstIn: entry.clockInAt, lastOut: out, open: entry.status !== "closed" });
        else {
          if (entry.clockInAt < seen.firstIn) seen.firstIn = entry.clockInAt;
          if (out && (!seen.lastOut || out > seen.lastOut)) seen.lastOut = out;
          if (entry.status !== "closed") seen.open = true;
        }
      }
      let late = 0;
      let early = 0;
      for (const shift of shifts) {
        const seen = matched.get(shift.id);
        if (!seen) continue;
        late += lateMinutes(shift.startsAt, seen.firstIn, rules.graceMinutes);
        if (seen.lastOut && !seen.open) early += earlyMinutes(shift.endsAt, seen.lastOut, rules.graceMinutes);
      }

      const lastShiftEnd = shifts.reduce<Date | null>((latest, shift) => (!latest || shift.endsAt > latest ? shift.endsAt : latest), null);
      const firstShiftStart = shifts.reduce<Date | null>((earliest, shift) => (!earliest || shift.startsAt < earliest ? shift.startsAt : earliest), null);
      let status: AttendanceStatus;
      if (entries.length > 0) status = "present";
      else if (onLeave) status = "leave";
      else if (onHoliday) status = "holiday";
      else if (!expected) status = "off";
      // A day is missed once it is over: a shift once it has ended, a working day once the day has.
      else if (day < person.today || (day === person.today && expected === "shift" && lastShiftEnd !== null && lastShiftEnd <= input.now)) status = "absent";
      else status = "pending";

      const dailyOvertime = overtime && dailyAfter !== null ? Math.max(0, worked - dailyAfter * 60) : 0;
      week.workedMinutes += worked;
      week.dailyOvertimeMinutes += dailyOvertime;
      weekRegular += worked - dailyOvertime;
      if (day < input.from) continue;
      days.push({
        employeeId: person.id,
        day,
        locationId: shifts[0]?.locationId ?? entries[0]?.locationId ?? person.homeLocationId,
        expected,
        status,
        shifts: shifts.length,
        scheduledMinutes: shifts.reduce((total, shift) => total + shiftMinutes(shift), 0),
        firstShiftStart,
        lastShiftEnd,
        lateMinutes: late,
        earlyMinutes: early,
        workedMinutes: worked,
        outsideMinutes: outside,
        dailyOvertimeMinutes: dailyOvertime,
        entries: entries.length,
        missingOut: entries.filter((entry) => entry.status === "missing_out").length,
        onHoliday,
      });
    }
    closeWeek();
  }
  return { days, weeks };
}

/** Minutes as hours, two places: what the report columns show. */
export function hoursOf(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}
