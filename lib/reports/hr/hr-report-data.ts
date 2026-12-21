import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { addDays } from "@/lib/dates/business-time";
import { hasPermission } from "@/lib/access/permissions";
import { holidaysBetween } from "@/lib/hr/holidays";
import { hrDay, weekStart } from "@/lib/hr/hr-time";
import { branchTimeZones } from "@/lib/hr/hr-time-server";
import { employeeInScope } from "@/lib/hr/pay-access";
import { publishedShiftsFor } from "@/lib/hr/roster";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrDepartments, hrLeaveRequests, hrTimeBreaks, hrTimeEntries, locations } from "@/lib/pg/schema";
import type { WeekDay } from "@/lib/hr/hr-values";
import { branchCondition, type ReportViewer } from "@/lib/reports/report-context";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { attendanceOf, type AttendanceDay, type AttendanceEntry, type AttendancePerson, type AttendanceWeek } from "@/lib/reports/hr/attendance-facts";

/**
 * What the HR reports and widgets read (docs/HRM_PLAN.md §4.16): the people a
 * viewer may see, their time entries, shifts, leave and holidays, counted by
 * lib/reports/hr/attendance-facts.ts.
 *
 * A viewer kept to some branches (§4.2) sees the people whose home or other
 * branch is one of theirs, and only the hours and shifts worked at their
 * branches; a branch asked for narrows both to it.
 */

/** Pay figures (labour cost, advances) leave the server only with `hr.view_pay` (P4). */
export function canViewPay(viewer: Pick<ReportViewer, "permissions">): boolean {
  return hasPermission(viewer.permissions, "hr.view_pay");
}

/** The people working at a branch: home there, or there too. */
export function employeesAtBranch(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    sql`exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${employeeLocations.locationId} = ${locationId})`,
  )!;
}

/** The viewer's people, narrowed to a branch when one is asked for. */
export function peopleCondition(viewer: Pick<ReportViewer, "scope">, locationId: string | null): SQL | undefined {
  if (locationId && !isValidId(locationId)) return sql`false`;
  return and(employeeInScope(viewer.scope), locationId ? employeesAtBranch(locationId.toLowerCase()) : undefined);
}

export interface HrReportPerson {
  id: string;
  code: string;
  name: string;
  status: "active" | "ended";
  homeLocationId: string;
  homeName: string;
  departmentId: string | null;
  departmentName: string | null;
  hireDate: string;
  endDate: string | null;
  workDays: number[];
  overtimeEligible: boolean;
}

/** The people employed at some time from `from` to `to` (every one when no days are given), by name. */
export async function reportPeople(viewer: Pick<ReportViewer, "scope">, locationId: string | null, days?: { from: string; to: string }): Promise<HrReportPerson[]> {
  const rows = await getDb()
    .select({
      id: employees._id,
      code: employees.code,
      name: employees.name,
      status: employees.status,
      homeLocationId: employees.homeLocationId,
      homeName: locations.name,
      departmentId: employees.departmentId,
      departmentName: hrDepartments.name,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      workDays: employees.workDays,
      overtimeEligible: employees.overtimeEligible,
    })
    .from(employees)
    .leftJoin(locations, eq(locations._id, employees.homeLocationId))
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .where(
      and(
        peopleCondition(viewer, locationId),
        days ? lte(employees.hireDate, days.to) : undefined,
        days ? or(isNull(employees.endDate), gte(employees.endDate, days.from)) : undefined,
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code));
  return rows.map((row) => ({ ...row, homeName: row.homeName ?? "", workDays: [...row.workDays] }));
}

/** The time entries of these people from `from` to `to` (their days), at the branches read, with their breaks. */
export async function timeEntriesOf(
  viewer: Pick<ReportViewer, "scope">,
  locationId: string | null,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<Array<AttendanceEntry & { inSource: string; unconfirmed: boolean; edited: boolean; approvedAt: Date | null; payRunId: string | null }>> {
  if (employeeIds.length === 0) return [];
  const db = getDb();
  const rows = await db
    .select({
      id: hrTimeEntries._id,
      employeeId: hrTimeEntries.employeeId,
      locationId: hrTimeEntries.locationId,
      day: hrTimeEntries.day,
      clockInAt: hrTimeEntries.clockInAt,
      clockOutAt: hrTimeEntries.clockOutAt,
      status: hrTimeEntries.status,
      shiftId: hrTimeEntries.shiftId,
      inSource: hrTimeEntries.inSource,
      unconfirmed: hrTimeEntries.unconfirmed,
      edited: hrTimeEntries.edited,
      approvedAt: hrTimeEntries.approvedAt,
      payRunId: hrTimeEntries.payRunId,
    })
    .from(hrTimeEntries)
    .where(
      and(
        inArray(hrTimeEntries.employeeId, [...employeeIds]),
        gte(hrTimeEntries.day, from),
        lte(hrTimeEntries.day, to),
        branchCondition(viewer.scope, locationId, hrTimeEntries.locationId),
      ),
    )
    .orderBy(asc(hrTimeEntries.clockInAt), asc(hrTimeEntries._id));
  const breaks = rows.length
    ? await db
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt, endsAt: hrTimeBreaks.endsAt })
        .from(hrTimeBreaks)
        .where(inArray(hrTimeBreaks.timeEntryId, rows.map((row) => row.id)))
        .orderBy(asc(hrTimeBreaks.startsAt))
    : [];
  const breaksOf = new Map<string, Array<{ startsAt: Date; endsAt: Date | null }>>();
  for (const span of breaks) breaksOf.set(span.timeEntryId, [...(breaksOf.get(span.timeEntryId) ?? []), { startsAt: span.startsAt, endsAt: span.endsAt }]);
  return rows.map((row) => ({ ...row, breaks: breaksOf.get(row.id) ?? [] }));
}

/** The branches a viewer's figures are read at: the one asked for, theirs, or every one (undefined). */
function branchesRead(viewer: Pick<ReportViewer, "scope">, locationId: string | null): string[] | undefined {
  if (locationId) return [locationId.toLowerCase()];
  return viewer.scope.locationIds === null ? undefined : [...viewer.scope.locationIds];
}

export interface HrAttendance {
  settings: HrSettings;
  people: HrReportPerson[];
  days: AttendanceDay[];
  weeks: AttendanceWeek[];
}

/**
 * Attendance from `from` to `to` for the viewer's people: each day and the
 * weeks that end in the period. Entries and shifts are read from the first
 * day of `from`'s week, so a week begun before the period counts its first
 * days towards the weekly overtime.
 */
export async function loadAttendance(
  viewer: Pick<ReportViewer, "scope">,
  input: { from: string; to: string; locationId: string | null; now?: Date },
): Promise<HrAttendance> {
  const stored = await getSettingsLean();
  const settings = normalizeHrSettings((stored as { hr?: unknown }).hr);
  const now = input.now ?? new Date();
  const people = await reportPeople(viewer, input.locationId, input);
  if (people.length === 0) return { settings, people, days: [], weeks: [] };
  const ids = people.map((person) => person.id);
  const first = weekStart(input.from, settings.weekStartsOn as WeekDay);
  const lastWeekEnd = addDays(weekStart(input.to, settings.weekStartsOn as WeekDay), 6);
  const branches = branchesRead(viewer, input.locationId);
  const db = getDb();
  const [entries, shifts, leave, holidays, zones] = await Promise.all([
    timeEntriesOf(viewer, input.locationId, ids, first, input.to),
    publishedShiftsFor({ employeeIds: ids, from: first, to: lastWeekEnd, locationIds: branches }),
    db
      .select({ employeeId: hrLeaveRequests.employeeId, fromDay: hrLeaveRequests.fromDay, toDay: hrLeaveRequests.toDay })
      .from(hrLeaveRequests)
      .where(and(inArray(hrLeaveRequests.employeeId, ids), eq(hrLeaveRequests.status, "approved"), lte(hrLeaveRequests.fromDay, input.to), gte(hrLeaveRequests.toDay, first))),
    holidaysBetween(db, first, input.to),
    branchTimeZones(people.map((person) => person.homeLocationId), stored as { general?: { timezone?: unknown } }),
  ]);
  const holidayDays = new Map<string, Set<string>>();
  for (const person of people) {
    holidayDays.set(person.id, new Set(holidays.filter((holiday) => holiday.locationId === null || holiday.locationId === person.homeLocationId).map((holiday) => holiday.day)));
  }
  const attendancePeople: AttendancePerson[] = people.map((person) => ({
    id: person.id,
    homeLocationId: person.homeLocationId,
    workDays: person.workDays,
    hireDate: person.hireDate,
    endDate: person.endDate,
    overtimeEligible: person.overtimeEligible,
    today: hrDay(now, zones.get(person.homeLocationId) ?? "UTC"),
    expectedHere: branches === undefined || branches.includes(person.homeLocationId),
  }));
  const { days, weeks } = attendanceOf({
    from: input.from,
    to: input.to,
    now,
    rules: settings,
    people: attendancePeople,
    entries,
    shifts: shifts.map((shift) => ({ ...shift, id: shift._id })),
    leave,
    holidays: holidayDays,
  });
  return { settings, people, days, weeks };
}
