import "server-only";

import { and, asc, eq, exists, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { NotFoundError, invalidValueError } from "@/lib/api/errors";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { addDays, isDay } from "@/lib/dates/business-time";
import {
  attendanceLoadFrom,
  attendanceRulesOf,
  countEntry,
  isMissingOut,
  summarizeAttendance,
  type AttendanceSummary,
  type DayResult,
  type DayStatus,
  type RuleEntry,
  type RuleLeave,
} from "@/lib/hr/attendance-rules";
import { holidaysBetween } from "@/lib/hr/holidays";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZones, businessTimeZone } from "@/lib/hr/hr-time-server";
import type { EmployeeStatus, TimeEntrySource, TimeEntryStatus } from "@/lib/hr/hr-values";
import { publishedShiftsFor } from "@/lib/hr/roster";
import { workedMinutesOf, type ClockState } from "@/lib/hr/time-clock-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrDepartments, hrLeaveRequests, hrLeaveTypes, hrTimeBreaks, hrTimeEntries, locations } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Attendance read from the database (docs/HRM_PLAN.md §4.4): each person's
 * time entries, published shifts, approved leave and holidays, run through
 * lib/hr/attendance-rules.ts. The timesheets, Attendance → Today, the HR
 * reports and the pay run read hours here, so the numbers agree.
 *
 * For pay, `attendanceFor({ count: "payable" })` counts only the entries
 * confirmed and approved (P11, P16); the warnings still name the others.
 *
 * Reads only: time entries are written by the clock (`recordClockEvent`)
 * and the timesheet service (lib/hr/timesheets.ts). No scope here: callers
 * decide whose attendance a viewer may read.
 */

/** Someone's attendance facts from their HR file. */
export interface AttendancePerson {
  _id: string;
  code: string;
  name: string;
  jobTitle: string | null;
  departmentName: string | null;
  homeLocationId: string;
  homeLocationName: string | null;
  status: EmployeeStatus;
  workDays: number[];
  hireDate: string;
  endDate: string | null;
  overtimeEligible: boolean;
}

/** A time entry as the screens and the file show it, on its branch's clock. */
export interface TimeEntryView {
  id: string;
  employeeId: string;
  locationId: string;
  locationName: string | null;
  timeZone: string;
  day: string;
  clockInAt: string;
  clockOutAt: string | null;
  /** `missing_out` also for an entry open past "clock out missing after" (P12). */
  status: TimeEntryStatus;
  inSource: TimeEntrySource;
  outSource: TimeEntrySource | null;
  unconfirmed: boolean;
  confirmedByName: string | null;
  confirmedAt: string | null;
  edited: boolean;
  note: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  /** In an approved pay run (P16): it cannot change. */
  locked: boolean;
  inByName: string | null;
  outByName: string | null;
  breaks: Array<{ startsAt: string; endsAt: string | null }>;
  breakMinutes: number;
  workedMinutes: number;
  version: number;
}

/** A day as the screens read it: the rules' day with its instants as text. */
export type DayView = Omit<DayResult, "shifts"> & {
  shifts: Array<{ id: string; startsAt: string; endsAt: string; lateMinutes: number; earlyMinutes: number; missed: boolean }>;
};

export interface PersonAttendance {
  person: AttendancePerson;
  /** The person's home branch's clock, and today on it. */
  timeZone: string;
  today: string;
  summary: AttendanceSummary;
  entries: TimeEntryView[];
}

export const PERSON_COLUMNS = {
  _id: employees._id,
  code: employees.code,
  name: employees.name,
  jobTitle: employees.jobTitle,
  departmentName: hrDepartments.name,
  homeLocationId: employees.homeLocationId,
  homeLocationName: locations.name,
  status: employees.status,
  workDays: employees.workDays,
  hireDate: employees.hireDate,
  endDate: employees.endDate,
  overtimeEligible: employees.overtimeEligible,
};

/** People by a condition, by name: the facts attendance is counted by. */
export async function attendancePeople(where: SQL | undefined, executor: Executor = getDb(), limit = 500): Promise<AttendancePerson[]> {
  return executor
    .select(PERSON_COLUMNS)
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .leftJoin(locations, eq(locations._id, employees.homeLocationId))
    .where(where)
    .orderBy(asc(employees.name), asc(employees.code))
    .limit(limit);
}

/** People at a branch: home there, or working there too. */
export function employeesAt(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    exists(
      getDb()
        .select({ one: sql`1` })
        .from(employeeLocations)
        .where(and(eq(employeeLocations.employeeId, employees._id), eq(employeeLocations.locationId, locationId))),
    ),
  )!;
}

/** People employed some day from `from` to `to`. */
export function employedBetween(from: string, to: string): SQL {
  return and(lte(employees.hireDate, to), or(isNull(employees.endDate), gte(employees.endDate, from)))!;
}

type EntryRow = typeof hrTimeEntries.$inferSelect;

/** Time entries with their breaks, days `from` to `to`. */
async function entriesBetween(executor: Executor, employeeIds: readonly string[], from: string, to: string) {
  const rows = await executor
    .select({ entry: hrTimeEntries, locationName: locations.name })
    .from(hrTimeEntries)
    .leftJoin(locations, eq(locations._id, hrTimeEntries.locationId))
    .where(and(inArray(hrTimeEntries.employeeId, [...employeeIds]), gte(hrTimeEntries.day, from), lte(hrTimeEntries.day, to)))
    .orderBy(asc(hrTimeEntries.clockInAt));
  const breaks = rows.length
    ? await executor
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt, endsAt: hrTimeBreaks.endsAt })
        .from(hrTimeBreaks)
        .where(inArray(hrTimeBreaks.timeEntryId, rows.map((row) => row.entry._id)))
        .orderBy(asc(hrTimeBreaks.startsAt))
    : [];
  const breaksOf = new Map<string, Array<{ startsAt: Date; endsAt: Date | null }>>();
  for (const span of breaks) breaksOf.set(span.timeEntryId, [...(breaksOf.get(span.timeEntryId) ?? []), { startsAt: span.startsAt, endsAt: span.endsAt }]);
  return rows.map((row) => ({ ...row.entry, locationName: row.locationName, breaks: breaksOf.get(row.entry._id) ?? [] }));
}

type LoadedEntry = Awaited<ReturnType<typeof entriesBetween>>[number];

function ruleEntryOf(entry: LoadedEntry): RuleEntry {
  return {
    id: entry._id,
    day: entry.day,
    clockInAt: entry.clockInAt,
    clockOutAt: entry.clockOutAt,
    status: entry.status,
    breaks: entry.breaks,
    shiftId: entry.shiftId,
    unconfirmed: entry.unconfirmed,
    approved: entry.approvedAt !== null,
  };
}

/** One entry as the screens read it. */
export function entryView(entry: LoadedEntry, settings: HrSettings, timeZone: string, now: Date): TimeEntryView {
  const rules = attendanceRulesOf(settings);
  const missing = isMissingOut(entry, now, hrDay(now, timeZone), rules);
  const count = countEntry(ruleEntryOf(entry), rules);
  const breakMinutes = entry.status === "closed" ? count.breakMinutes : workedBreaks(entry.breaks, now);
  return {
    id: entry._id,
    employeeId: entry.employeeId,
    locationId: entry.locationId,
    locationName: entry.locationName,
    timeZone,
    day: entry.day,
    clockInAt: entry.clockInAt.toISOString(),
    clockOutAt: entry.clockOutAt?.toISOString() ?? null,
    status: missing ? "missing_out" : entry.status,
    inSource: entry.inSource,
    outSource: entry.outSource,
    unconfirmed: entry.unconfirmed,
    confirmedByName: entry.confirmedByName,
    confirmedAt: entry.confirmedAt?.toISOString() ?? null,
    edited: entry.edited,
    note: entry.note,
    approvedAt: entry.approvedAt?.toISOString() ?? null,
    approvedByName: entry.approvedByName,
    locked: entry.payRunId !== null,
    inByName: entry.inByName,
    outByName: entry.outByName,
    breaks: entry.breaks.map((span) => ({ startsAt: span.startsAt.toISOString(), endsAt: span.endsAt?.toISOString() ?? null })),
    breakMinutes,
    workedMinutes: count.workedMinutes,
    version: entry.version,
  };
}

function workedBreaks(breaks: ReadonlyArray<{ startsAt: Date; endsAt: Date | null }>, now: Date): number {
  return Math.floor(breaks.reduce((sum, span) => sum + Math.max(0, (span.endsAt ?? now).getTime() - span.startsAt.getTime()), 0) / 60_000);
}

/** Approved leave of these people from `from` to `to`, one row a day (§4.6). */
async function leaveDaysBetween(executor: Executor, employeeIds: readonly string[], from: string, to: string): Promise<Map<string, RuleLeave[]>> {
  const rows = await executor
    .select({
      employeeId: hrLeaveRequests.employeeId,
      fromDay: hrLeaveRequests.fromDay,
      toDay: hrLeaveRequests.toDay,
      startsHalf: hrLeaveRequests.startsHalf,
      endsHalf: hrLeaveRequests.endsHalf,
      typeName: hrLeaveTypes.name,
      paid: hrLeaveTypes.paid,
    })
    .from(hrLeaveRequests)
    .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
    .where(and(inArray(hrLeaveRequests.employeeId, [...employeeIds]), eq(hrLeaveRequests.status, "approved"), lte(hrLeaveRequests.fromDay, to), gte(hrLeaveRequests.toDay, from)));
  const byPerson = new Map<string, RuleLeave[]>();
  for (const row of rows) {
    const days: RuleLeave[] = byPerson.get(row.employeeId) ?? [];
    for (let day = row.fromDay > from ? row.fromDay : from; day <= row.toDay && day <= to; day = addDays(day, 1)) {
      const half = (day === row.fromDay && row.startsHalf) || (day === row.toDay && row.endsHalf);
      days.push({ day, typeName: row.typeName, paid: row.paid, half });
    }
    byPerson.set(row.employeeId, days);
  }
  return byPerson;
}

/**
 * The attendance of these people from `from` to `to` (both included), each
 * on their home branch's clock. `count: "payable"` counts only confirmed,
 * approved entries, as the pay run does.
 */
export async function attendanceFor(input: {
  people: readonly AttendancePerson[];
  from: string;
  to: string;
  now?: Date;
  settings?: HrSettings;
  count?: "worked" | "payable";
  executor?: Executor;
}): Promise<Map<string, PersonAttendance>> {
  const executor = input.executor ?? getDb();
  const now = input.now ?? new Date();
  const stored = input.settings ? null : await getSettingsLean();
  const settings = input.settings ?? normalizeHrSettings(stored!.hr);
  const rules = attendanceRulesOf(settings);
  const result = new Map<string, PersonAttendance>();
  if (input.people.length === 0 || !isDay(input.from) || !isDay(input.to) || input.to < input.from) return result;

  const ids = input.people.map((person) => person._id);
  const loadFrom = attendanceLoadFrom(input.from, rules.weekStartsOn);
  // A night shift the day before, and an entry the day after matched to the last day's.
  const entries = await entriesBetween(executor, ids, addDays(loadFrom, -1), addDays(input.to, 1));
  const shifts = await publishedShiftsFor({ employeeIds: ids, from: addDays(loadFrom, -1), to: input.to }, executor);
  const leave = await leaveDaysBetween(executor, ids, loadFrom, input.to);
  const holidays = await holidaysBetween(executor, loadFrom, input.to);
  const zones = await branchTimeZones([...input.people.map((person) => person.homeLocationId), ...entries.map((entry) => entry.locationId)], stored ?? undefined);
  const business = await businessTimeZone(stored ?? undefined);

  for (const person of input.people) {
    const timeZone = zones.get(person.homeLocationId) ?? business;
    const today = hrDay(now, timeZone);
    const own = entries.filter((entry) => entry.employeeId === person._id);
    const summary = summarizeAttendance({
      from: input.from,
      to: input.to,
      today,
      now,
      person: { workDays: person.workDays, hireDate: person.hireDate, endDate: person.endDate, overtimeEligible: person.overtimeEligible },
      entries: own.map(ruleEntryOf),
      shifts: shifts.filter((shift) => shift.employeeId === person._id).map((shift) => ({ id: shift._id, day: shift.day, startsAt: shift.startsAt, endsAt: shift.endsAt })),
      leave: leave.get(person._id) ?? [],
      holidays: holidays.filter((holiday) => holiday.locationId === null || holiday.locationId === person.homeLocationId),
      rules,
      count: input.count,
    });
    const inPeriod = new Set(summary.entries.map((entry) => entry.entryId));
    result.set(person._id, {
      person,
      timeZone,
      today,
      summary,
      entries: own.filter((entry) => inPeriod.has(entry._id)).map((entry) => entryView(entry, settings, zones.get(entry.locationId) ?? timeZone, now)),
    });
  }
  return result;
}

/** A day's instants as text, for the screens. */
export function dayView(day: DayResult): DayView {
  return { ...day, shifts: day.shifts.map((shift) => ({ ...shift, startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString() })) };
}

/** One entry with its breaks, for the timesheet service. */
export async function loadEntry(executor: Executor, id: string): Promise<(EntryRow & { locationName: string | null; breaks: Array<{ startsAt: Date; endsAt: Date | null }> }) | null> {
  if (!isValidId(id)) return null;
  const [row] = await executor.select({ employeeId: hrTimeEntries.employeeId, day: hrTimeEntries.day }).from(hrTimeEntries).where(eq(hrTimeEntries._id, id)).limit(1);
  if (!row) return null;
  return (await entriesBetween(executor, [row.employeeId], row.day, row.day)).find((entry) => entry._id === id) ?? null;
}

// ── Attendance → Today ──────────────────────────────────────────────────────

export interface TodayRow {
  employeeId: string;
  code: string;
  name: string;
  jobTitle: string | null;
  homeLocationId: string;
  /** Where they stand on the clock at any branch: in, on a break, or out. */
  state: ClockState;
  /** Since when they are in or on a break. */
  since: string | null;
  /** Where they are clocked in, when not here. */
  clockedInAt: string | null;
  firstIn: string | null;
  lastOut: string | null;
  shifts: Array<{ startsAt: string; endsAt: string; locationId: string; locationName: string | null }>;
  status: DayStatus;
  lateMinutes: number;
  earlyMinutes: number;
  /** Minutes worked today, the time so far of an entry still open. */
  workedMinutes: number;
  leave: { typeName: string; half: boolean } | null;
  holiday: string | null;
  missingOut: number;
  unconfirmed: number;
}

export interface AttendanceToday {
  locationId: string;
  timeZone: string;
  day: string;
  now: string;
  branches: Array<{ _id: string; name: string }>;
  rows: TodayRow[];
}

/**
 * A branch's people today (Attendance → Today): who is in, on a break, not in
 * yet, late, absent or away, on the branch's clock. Its people are those whose
 * home or another branch it is, employed today, and anyone clocked in there.
 */
export async function attendanceToday(
  viewer: { scope: LocationScope },
  input: { locationId: string; branches: Array<{ _id: string; name: string }> },
  now = new Date(),
): Promise<AttendanceToday> {
  if (!isValidId(input.locationId)) throw invalidValueError("locationId");
  assertLocationAccess(viewer.scope, input.locationId);
  const stored = await getSettingsLean();
  const settings = normalizeHrSettings(stored.hr);
  const zone = (await branchTimeZones([input.locationId], stored)).get(input.locationId);
  if (!zone || !input.branches.some((branch) => branch._id === input.locationId)) throw new NotFoundError("Branch");
  const day = hrDay(now, zone);
  const here = or(
    and(employeesAt(input.locationId), eq(employees.status, "active"), employedBetween(day, day)),
    exists(
      getDb()
        .select({ one: sql`1` })
        .from(hrTimeEntries)
        .where(and(eq(hrTimeEntries.employeeId, employees._id), eq(hrTimeEntries.locationId, input.locationId), eq(hrTimeEntries.day, day))),
    ),
  );
  const people = await attendancePeople(here);
  const attendance = await attendanceFor({ people, from: day, to: day, now, settings });

  const ids = people.map((person) => person._id);
  // Where each stands on the clock now, at any branch.
  const open = ids.length
    ? await getDb()
        .select({ _id: hrTimeEntries._id, employeeId: hrTimeEntries.employeeId, locationId: hrTimeEntries.locationId, day: hrTimeEntries.day, clockInAt: hrTimeEntries.clockInAt, status: hrTimeEntries.status, locationName: locations.name })
        .from(hrTimeEntries)
        .leftJoin(locations, eq(locations._id, hrTimeEntries.locationId))
        .where(and(inArray(hrTimeEntries.employeeId, ids), eq(hrTimeEntries.status, "open")))
    : [];
  const rules = attendanceRulesOf(settings);
  const live = open.filter((entry) => !isMissingOut(entry, now, day, rules));
  const breaks = live.length
    ? await getDb()
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt, endsAt: hrTimeBreaks.endsAt })
        .from(hrTimeBreaks)
        .where(inArray(hrTimeBreaks.timeEntryId, live.map((entry) => entry._id)))
    : [];
  const shiftRows = await publishedShiftsFor({ employeeIds: ids, from: day, to: day });
  const branchNames = new Map(input.branches.map((branch) => [branch._id, branch.name]));

  const rows: TodayRow[] = people.map((person) => {
    const own = attendance.get(person._id)!;
    const today = own.summary.days[0]!;
    const entry = live.find((row) => row.employeeId === person._id);
    const entryBreaks = entry ? breaks.filter((span) => span.timeEntryId === entry._id) : [];
    const openBreak = entryBreaks.find((span) => !span.endsAt);
    const closed = own.entries.filter((row) => row.clockOutAt);
    const liveMinutes = entry ? workedMinutesOf(entry.clockInAt, now, entryBreaks, settings.paidBreakMinutes) : 0;
    return {
      employeeId: person._id,
      code: person.code,
      name: person.name,
      jobTitle: person.jobTitle,
      homeLocationId: person.homeLocationId,
      state: entry ? (openBreak ? "break" : "in") : "out",
      since: (openBreak?.startsAt ?? entry?.clockInAt)?.toISOString() ?? null,
      clockedInAt: entry && entry.locationId !== input.locationId ? entry.locationName : null,
      firstIn: own.entries[0]?.clockInAt ?? null,
      lastOut: closed.length ? closed[closed.length - 1]!.clockOutAt : null,
      shifts: shiftRows
        .filter((shift) => shift.employeeId === person._id)
        .map((shift) => ({ startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString(), locationId: shift.locationId, locationName: branchNames.get(shift.locationId) ?? null })),
      status: today.status,
      lateMinutes: today.lateMinutes,
      earlyMinutes: today.earlyMinutes,
      workedMinutes: today.workedMinutes + liveMinutes,
      leave: today.leave ? { typeName: today.leave.typeName, half: today.leave.half } : null,
      holiday: today.holiday?.name ?? null,
      missingOut: today.missingOut,
      unconfirmed: today.unconfirmed,
    };
  });
  return { locationId: input.locationId, timeZone: zone, day, now: now.toISOString(), branches: input.branches, rows };
}
