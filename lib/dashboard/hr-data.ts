import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNull, lte, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { addDays } from "@/lib/dates/business-time";
import { employeeOfUser } from "@/lib/hr/employee-core";
import type { PayRunKind, PayRunStatus } from "@/lib/hr/hr-values";
import { daysBetween, hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import { payPeriodOf, type PayPeriod } from "@/lib/hr/pay-calc";
import { payRunInScope } from "@/lib/hr/pay-runs";
import { isStaleOpenEntry } from "@/lib/hr/time-clock-rules";
import { listTimesheets } from "@/lib/hr/timesheets";
import { getDb } from "@/lib/pg/client";
import { employeeDocuments, employeePayRates, employees, hrLeaveRequests, hrLeaveTypes, hrShifts, hrTimeBreaks, hrTimeEntries, locations, payRuns } from "@/lib/pg/schema";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { branchCondition } from "@/lib/reports/report-context";
import { loadAttendance, peopleCondition } from "@/lib/reports/hr/hr-report-data";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The HR widgets' figures (docs/HRM_PLAN.md §4.16, W2-D): who is at work now,
 * today's attendance, the leave waiting for a decision, and the signed-in
 * person's own shift on the till home; on the HR dashboard, today's counts,
 * the hours still to fix, the last days, the leave ahead, the documents running
 * out and where payroll stands. Names and times only, pay only in
 * `payrollStatus` (its widget takes `hr.view_pay`); a branch-bound viewer reads
 * their branches' people, as the HR reports do.
 */

export interface ClockedInPerson {
  employeeId: string;
  name: string;
  /** Clocked in at, or the break started at. */
  since: string;
  onBreak: boolean;
}

export interface ClockedInBranch {
  locationId: string;
  name: string;
  people: ClockedInPerson[];
}

/** Everyone clocked in now, by branch: an entry open past "clock out missing after" is not counted (P12). */
export async function clockedInNow(scope: DashboardScope): Promise<ClockedInBranch[]> {
  const { viewer, clock, locationId } = scope;
  const stored = await getSettingsLean();
  const settings = normalizeHrSettings((stored as { hr?: unknown }).hr);
  const db = getDb();
  const open = await db
    .select({
      _id: hrTimeEntries._id,
      employeeId: hrTimeEntries.employeeId,
      locationId: hrTimeEntries.locationId,
      day: hrTimeEntries.day,
      clockInAt: hrTimeEntries.clockInAt,
      name: employees.name,
      branch: locations.name,
    })
    .from(hrTimeEntries)
    .innerJoin(employees, eq(employees._id, hrTimeEntries.employeeId))
    .leftJoin(locations, eq(locations._id, hrTimeEntries.locationId))
    .where(and(eq(hrTimeEntries.status, "open"), branchCondition(viewer.scope, locationId, hrTimeEntries.locationId), peopleCondition(viewer, null)))
    .orderBy(asc(hrTimeEntries.clockInAt));
  const zones = await branchTimeZones(open.map((entry) => entry.locationId), stored as { general?: { timezone?: unknown } });
  const live = open.filter((entry) => !isStaleOpenEntry(entry, clock.now, hrDay(clock.now, zones.get(entry.locationId) ?? clock.timezone), settings.missingClockOutHours));
  const breaks = live.length
    ? await db
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt })
        .from(hrTimeBreaks)
        .where(and(inArray(hrTimeBreaks.timeEntryId, live.map((entry) => entry._id)), isNull(hrTimeBreaks.endsAt)))
    : [];
  const breakOf = new Map(breaks.map((span) => [span.timeEntryId, span.startsAt]));
  const branches = new Map<string, ClockedInBranch>();
  for (const entry of live) {
    const branch = branches.get(entry.locationId) ?? { locationId: entry.locationId, name: entry.branch ?? "", people: [] };
    const pause = breakOf.get(entry._id);
    branch.people.push({ employeeId: entry.employeeId, name: entry.name, since: (pause ?? entry.clockInAt).toISOString(), onBreak: Boolean(pause) });
    branches.set(entry.locationId, branch);
  }
  return [...branches.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface TodayPerson {
  employeeId: string;
  name: string;
  /** The first shift's start, when there is one. */
  shiftStart: string | null;
  lateMinutes: number;
}

export interface TodayBoard {
  notIn: TodayPerson[];
  absent: TodayPerson[];
  late: TodayPerson[];
}

/**
 * Today's attendance (§4.4): whose shift started past its grace with no clock
 * in yet, who missed a shift that is over, and who came in late. `allNotIn`:
 * everyone due today and not in yet, as HR → Attendance counts them, a shift
 * still to come or a working day with no roster included.
 */
export async function todayBoard(scope: DashboardScope, options: { allNotIn?: boolean } = {}): Promise<TodayBoard> {
  const { viewer, clock, locationId } = scope;
  const { settings, people, days } = await loadAttendance(viewer, { from: clock.today, to: clock.today, locationId, now: clock.now });
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  const graceMs = settings.graceMinutes * 60_000;
  const person = (day: (typeof days)[number]): TodayPerson => ({
    employeeId: day.employeeId,
    name: nameOf.get(day.employeeId) ?? "",
    shiftStart: day.firstShiftStart?.toISOString() ?? null,
    lateMinutes: day.lateMinutes,
  });
  const byStart = (a: TodayPerson, b: TodayPerson) => (a.shiftStart ?? "").localeCompare(b.shiftStart ?? "") || a.name.localeCompare(b.name);
  return {
    notIn: days
      .filter((day) => day.status === "pending" && (options.allNotIn || (day.expected === "shift" && day.firstShiftStart !== null && day.firstShiftStart.getTime() + graceMs < clock.now.getTime())))
      .map(person)
      .sort(byStart),
    absent: days.filter((day) => day.status === "absent").map(person).sort(byStart),
    late: days.filter((day) => day.lateMinutes > 0).map(person).sort((a, b) => b.lateMinutes - a.lateMinutes || a.name.localeCompare(b.name)),
  };
}

export interface HrFigures {
  /** Employed today. */
  employed: number;
  /** Clocked in today, gone home since or not. */
  present: number;
  notIn: number;
  late: number;
  absent: number;
  /** A day without a roster is missed only once it is over, so today's absent says little until then. */
  absentYesterday: number;
  onLeave: number;
}

/** The HR dashboard's figures: how today stands, counted as HR → Attendance counts it. */
export async function hrFigures(scope: DashboardScope): Promise<HrFigures> {
  const { viewer, clock, locationId } = scope;
  const yesterday = addDays(clock.today, -1);
  const { people, days } = await loadAttendance(viewer, { from: yesterday, to: clock.today, locationId, now: clock.now });
  const today = days.filter((day) => day.day === clock.today);
  const withStatus = (status: (typeof days)[number]["status"]) => today.filter((day) => day.status === status).length;
  return {
    employed: people.filter((person) => person.hireDate <= clock.today && (!person.endDate || person.endDate >= clock.today)).length,
    present: withStatus("present"),
    notIn: withStatus("pending"),
    late: today.filter((day) => day.lateMinutes > 0).length,
    absent: withStatus("absent"),
    absentYesterday: days.filter((day) => day.day === yesterday && day.status === "absent").length,
    onLeave: withStatus("leave"),
  };
}

export interface HoursToFix {
  missingOut: number;
  unconfirmed: number;
  unapproved: number;
}

/** What the Timesheets tab has still to fix this pay period: the same figures it opens on. */
export async function hoursToFix(scope: DashboardScope): Promise<HoursToFix> {
  const { viewer, clock, locationId } = scope;
  const { rows } = await listTimesheets({ scope: viewer.scope }, { locationId: locationId ?? undefined }, clock.now);
  const total = (key: keyof HoursToFix) => rows.reduce((sum, row) => sum + row.totals[key], 0);
  return { missingOut: total("missingOut"), unconfirmed: total("unconfirmed"), unapproved: total("unapproved") };
}

/** How many days the HR dashboard's trend covers, today the last of them. */
export const HR_TREND_DAYS = 7;

export interface TrendDay {
  day: string;
  onTime: number;
  late: number;
  absent: number;
}

/** Each of the last days: who came on time, who came late and who missed it; today as far as it has gone. */
export async function attendanceTrend(scope: DashboardScope): Promise<TrendDay[]> {
  const { viewer, clock, locationId } = scope;
  const from = addDays(clock.today, 1 - HR_TREND_DAYS);
  const { days } = await loadAttendance(viewer, { from, to: clock.today, locationId, now: clock.now });
  return daysBetween(from, clock.today).map((day) => {
    const own = days.filter((entry) => entry.day === day);
    const present = own.filter((entry) => entry.status === "present");
    const late = present.filter((entry) => entry.lateMinutes > 0).length;
    return { day, onTime: present.length - late, late, absent: own.filter((entry) => entry.status === "absent").length };
  });
}

export interface DocumentRunningOut {
  id: string;
  employeeId: string;
  name: string;
  title: string;
  expiresOn: string;
}

/** The documents of people still employed that ran out or run out within Settings → HR's notice days, soonest first. */
export async function documentsRunningOut(scope: DashboardScope, limit = 6): Promise<{ days: number; total: number; documents: DocumentRunningOut[] }> {
  const { viewer, clock, locationId } = scope;
  const stored = await getSettingsLean();
  const days = normalizeHrSettings((stored as { hr?: unknown }).hr).documentExpiryNoticeDays;
  // `lte` leaves out a document with no expiry date.
  const where = and(isNull(employeeDocuments.deletedAt), lte(employeeDocuments.expiresOn, addDays(clock.today, days)), eq(employees.status, "active"), peopleCondition(viewer, locationId));
  const db = getDb();
  const [rows, [counted]] = await Promise.all([
    db
      .select({ id: employeeDocuments._id, employeeId: employees._id, name: employees.name, title: employeeDocuments.title, expiresOn: employeeDocuments.expiresOn })
      .from(employeeDocuments)
      .innerJoin(employees, eq(employees._id, employeeDocuments.employeeId))
      .where(where)
      .orderBy(asc(employeeDocuments.expiresOn), asc(employees.name))
      .limit(limit),
    db.select({ total: count() }).from(employeeDocuments).innerJoin(employees, eq(employees._id, employeeDocuments.employeeId)).where(where),
  ]);
  return { days, total: counted?.total ?? 0, documents: rows.map((row) => ({ ...row, expiresOn: row.expiresOn! })) };
}

/** A pay run as the HR dashboard reads it. */
export interface PayrollRunFacts {
  id: string;
  number: string;
  kind: PayRunKind;
  status: PayRunStatus;
  periodStart: string;
  periodEnd: string;
  net: number;
  paid: number;
}

export interface PayrollFigures {
  /** The regular run of the period, the newest when branches have one each; none yet is usual until the period ends. */
  run: Pick<PayrollRunFacts, "id" | "number" | "status" | "net"> | null;
  drafts: number;
  inReview: number;
  stillToPay: number;
}

/** Where payroll stands, from the runs read: bonus runs count towards what is still to do, but are never the period's run. */
export function payrollFigures(runs: readonly PayrollRunFacts[], period: PayPeriod | null): PayrollFigures {
  const run = period ? runs.find((entry) => entry.kind === "regular" && entry.periodStart === period.from && entry.periodEnd === period.to) : undefined;
  return {
    run: run ? { id: run.id, number: run.number, status: run.status, net: run.net } : null,
    drafts: runs.filter((entry) => entry.status === "draft").length,
    inReview: runs.filter((entry) => entry.status === "in_review").length,
    stillToPay: runs.filter((entry) => entry.status === "approved" || entry.status === "part_paid").reduce((sum, entry) => sum + entry.net - entry.paid, 0),
  };
}

export interface PayrollStatus extends PayrollFigures {
  /** The usual pay frequency's period today; null for a weekly or fortnightly one before Settings → HR names its first day. */
  period: PayPeriod | null;
  /** People employed who have no pay rate: no pay run pays them. */
  noRate: number;
}

/**
 * Where payroll stands for the HR dashboard. With a branch picked, its runs and
 * those of every branch, whose figures are the whole run's.
 */
export async function payrollStatus(scope: DashboardScope): Promise<PayrollStatus> {
  const { viewer, clock, locationId } = scope;
  const stored = await getSettingsLean();
  const hr = normalizeHrSettings((stored as { hr?: unknown }).hr);
  const period = payPeriodOf(hr.defaultPayFrequency, clock.today, hr);
  const db = getDb();
  const [runs, [unrated]] = await Promise.all([
    db
      .select({
        id: payRuns._id,
        number: payRuns.number,
        kind: payRuns.kind,
        status: payRuns.status,
        periodStart: payRuns.periodStart,
        periodEnd: payRuns.periodEnd,
        net: payRuns.net,
        paid: payRuns.paid,
      })
      .from(payRuns)
      .where(
        and(
          payRunInScope(viewer.scope),
          locationId ? or(eq(payRuns.locationId, locationId), isNull(payRuns.locationId)) : undefined,
          ne(payRuns.status, "void"),
          or(inArray(payRuns.status, ["draft", "in_review", "approved", "part_paid"]), period ? and(eq(payRuns.periodStart, period.from), eq(payRuns.periodEnd, period.to)) : undefined),
        ),
      )
      .orderBy(desc(payRuns.createdAt)),
    db
      .select({ total: count() })
      .from(employees)
      .where(and(eq(employees.status, "active"), peopleCondition(viewer, locationId), notExists(db.select({ one: sql`1` }).from(employeePayRates).where(eq(employeePayRates.employeeId, employees._id))))),
  ]);
  return { ...payrollFigures(runs, period), period, noRate: unrated?.total ?? 0 };
}

export interface PendingLeave {
  id: string;
  employeeId: string;
  name: string;
  type: string;
  fromDay: string;
  toDay: string;
  days: number;
}

/** The leave requests waiting for a decision, soonest first, and how many there are. */
export async function pendingLeave(scope: DashboardScope, limit = 5): Promise<{ total: number; requests: PendingLeave[] }> {
  const { viewer, locationId } = scope;
  return leaveRequestsWhere(and(eq(hrLeaveRequests.status, "pending"), peopleCondition(viewer, locationId)), limit);
}

/** How far ahead the HR dashboard looks for leave. */
export const HR_LEAVE_AHEAD_DAYS = 7;

/** Approved leave running today or starting in the next days, soonest first, and how many there are. */
export async function leaveAhead(scope: DashboardScope, limit = 6): Promise<{ total: number; requests: PendingLeave[] }> {
  const { viewer, clock, locationId } = scope;
  return leaveRequestsWhere(
    and(
      eq(hrLeaveRequests.status, "approved"),
      lte(hrLeaveRequests.fromDay, addDays(clock.today, HR_LEAVE_AHEAD_DAYS)),
      gte(hrLeaveRequests.toDay, clock.today),
      peopleCondition(viewer, locationId),
    ),
    limit,
  );
}

async function leaveRequestsWhere(where: SQL | undefined, limit: number): Promise<{ total: number; requests: PendingLeave[] }> {
  const db = getDb();
  const [requests, [counted]] = await Promise.all([
    db
      .select({
        id: hrLeaveRequests._id,
        employeeId: hrLeaveRequests.employeeId,
        name: employees.name,
        type: hrLeaveTypes.name,
        fromDay: hrLeaveRequests.fromDay,
        toDay: hrLeaveRequests.toDay,
        days: hrLeaveRequests.days,
      })
      .from(hrLeaveRequests)
      .innerJoin(employees, eq(employees._id, hrLeaveRequests.employeeId))
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(where)
      .orderBy(asc(hrLeaveRequests.fromDay), asc(hrLeaveRequests.createdAt))
      .limit(limit),
    db.select({ total: count() }).from(hrLeaveRequests).innerJoin(employees, eq(employees._id, hrLeaveRequests.employeeId)).where(where),
  ]);
  return { total: counted?.total ?? 0, requests };
}

export interface MyShiftToday {
  timeZone: string;
  shifts: Array<{ startsAt: string; endsAt: string; branch: string }>;
  /** Clocked in now: since when, and whether on a break. */
  clockedIn: { since: string; onBreak: boolean } | null;
}

/**
 * The signed-in person's shifts today and where they stand on the clock
 * (P32, the till home's "My shift today"); null without an HR file, or with
 * no shift today and not clocked in.
 */
export async function myShiftToday(userId: string, now = new Date()): Promise<MyShiftToday | null> {
  const file = await employeeOfUser(userId);
  if (!file || file.status !== "active") return null;
  const timeZone = await branchTimeZone(file.homeLocationId);
  const today = hrDay(now, timeZone);
  const db = getDb();
  const [shifts, [open]] = await Promise.all([
    db
      .select({ startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt, branch: locations.name })
      .from(hrShifts)
      .leftJoin(locations, eq(locations._id, hrShifts.locationId))
      .where(and(eq(hrShifts.employeeId, file._id), eq(hrShifts.status, "published"), eq(hrShifts.day, today)))
      .orderBy(asc(hrShifts.startsAt)),
    db
      .select({
        clockInAt: hrTimeEntries.clockInAt,
        day: hrTimeEntries.day,
        breakAt: sql<Date | null>`(select max(${hrTimeBreaks.startsAt}) from ${hrTimeBreaks} where ${hrTimeBreaks.timeEntryId} = ${hrTimeEntries._id} and ${hrTimeBreaks.endsAt} is null)`,
      })
      .from(hrTimeEntries)
      .where(and(eq(hrTimeEntries.employeeId, file._id), eq(hrTimeEntries.status, "open")))
      .limit(1),
  ]);
  const settings = normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr);
  const live = open && !isStaleOpenEntry(open, now, today, settings.missingClockOutHours) ? open : null;
  if (shifts.length === 0 && !live) return null;
  const breakAt = live?.breakAt ? new Date(live.breakAt) : null;
  return {
    timeZone,
    shifts: shifts.map((shift) => ({ startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString(), branch: shift.branch ?? "" })),
    clockedIn: live ? { since: (breakAt ?? live.clockInAt).toISOString(), onBreak: breakAt !== null } : null,
  };
}
