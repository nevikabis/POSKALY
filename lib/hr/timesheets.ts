import "server-only";

import { and, asc, eq, gt, gte, ilike, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { ApiError, ConflictError, NotFoundError, ValidationError, invalidValueError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { assertLocationAccess, canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { addDays, isDay } from "@/lib/dates/business-time";
import {
  attendanceFor,
  attendancePeople,
  dayView,
  employedBetween,
  employeesAt,
  entryView,
  loadEntry,
  type AttendancePerson,
  type DayView,
  type PersonAttendance,
  type TimeEntryView,
} from "@/lib/hr/attendance";
import { labourPeopleOf, timesheetLabourWarnings } from "@/lib/hr/labour-checks";
import { labourHoursRulesOn, type LabourPerson, type LabourWarning } from "@/lib/hr/labour-rules";
import {
  entryProblems,
  isMissingOut,
  attendanceRulesOf,
  monthlyPeriodOf,
  type AttendanceTotals,
  type AttendanceWarning,
  type EntryProblem,
  type WeekResult,
} from "@/lib/hr/attendance-rules";
import { timesheetWaivers, type TimesheetWaivers } from "@/lib/hr/attendance-waivers";
import type { HrActor } from "@/lib/hr/hr-actor";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { hrDay, weekStart } from "@/lib/hr/hr-time";
import { branchTimeZone, businessTimeZone } from "@/lib/hr/hr-time-server";
import { employeesInScope, payRunLockFor } from "@/lib/hr/leave-requests";
import { rosterBranches } from "@/lib/hr/roster";
import { matchShift } from "@/lib/hr/time-clock-rules";
import type { TimesheetFilePerson } from "@/lib/hr/timesheet-export";
import type { TimeEntryCreateInput, TimeEntryUpdateInput } from "@/lib/hr/timesheet-schemas";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrShifts, hrTimeBreaks, hrTimeEntries } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Timesheets (docs/HRM_PLAN.md §4.4, P16): the hours of a period, per person
 * and per day, and the one writer of time entries besides the clock (rule 5).
 *
 * - A manager (`hr.manage_attendance`) types an entry by hand, changes one,
 *   or takes one out; each needs a reason, and the Activity log keeps the
 *   times before and after (hours are not private, §4.13).
 * - An entry taken offline (P11) is confirmed by its person at the till, or
 *   here by a manager, one or many at once. Pay counts confirmed ones only.
 * - Approving a period approves its closed, confirmed entries, for one
 *   person or everyone the viewer may see. A change after that takes the
 *   approval off that entry: it is approved again.
 * - An entry in an approved pay run (`pay_run_id`) cannot change, and no
 *   entry is added or moved onto a day such a run paid: a correction goes on
 *   the next period as an extra line (P16).
 * - A viewer kept to some branches sees the people whose home or other
 *   branch is theirs, and changes entries at their branches only.
 */

export const TIME_ENTRY_LOCKED_MESSAGE = "These hours are in an approved pay run and cannot change; correct them on the next period";

function lockedError(payRun: string | null): ApiError {
  const error = new ApiError(TIME_ENTRY_LOCKED_MESSAGE, 409, "TIME_ENTRY_LOCKED");
  if (payRun) error.details = { payRun };
  return error;
}

/** P16: every change by hand says why. */
function assertReason(reason: string | undefined): void {
  if (!reason?.trim()) throw new ValidationError({ reason: ["Say why"] });
}

function problemsError(problems: EntryProblem[]): ApiError {
  const error = new ApiError("The times do not add up", 422, "TIME_ENTRY_INVALID");
  error.details = { problems };
  return error;
}

/** The timesheets' first screen: the period, and the branches to choose from. */
interface PeriodFacts {
  settings: HrSettings;
  today: string;
  from: string;
  to: string;
  /** The current monthly pay period and the one before, for the presets. */
  period: { from: string; to: string };
  previousPeriod: { from: string; to: string };
  weekStart: string;
}

async function periodFacts(query: { from?: string; to?: string }, now: Date): Promise<PeriodFacts> {
  const stored = await getSettingsLean();
  const settings = normalizeHrSettings(stored.hr);
  const today = hrDay(now, await businessTimeZone(stored));
  const period = monthlyPeriodOf(today, settings.monthlyPeriodStartDay);
  const previousPeriod = monthlyPeriodOf(addDays(period.from, -1), settings.monthlyPeriodStartDay);
  if (query.from !== undefined && !isDay(query.from)) throw invalidValueError("from");
  if (query.to !== undefined && !isDay(query.to)) throw invalidValueError("to");
  const from = query.from ?? period.from;
  const to = query.to ?? (query.from ? query.from : period.to);
  if (to < from) throw invalidValueError("to");
  if (Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 1) throw new ApiError("Choose a period of a year or less", 400, "PERIOD_TOO_LONG");
  return { settings, today, from, to, period, previousPeriod, weekStart: weekStart(today, settings.weekStartsOn) };
}

// ── Reading ─────────────────────────────────────────────────────────────────

export type ApprovalState = "none" | "pending" | "partial" | "approved";

function approvalOf(totals: Pick<AttendanceTotals, "entries" | "unapproved">, closed: number): ApprovalState {
  if (closed === 0) return "none";
  if (totals.unapproved === 0) return "approved";
  return totals.unapproved === closed ? "pending" : "partial";
}

export interface TimesheetRow {
  employeeId: string;
  code: string;
  name: string;
  jobTitle: string | null;
  departmentName: string | null;
  homeLocationName: string | null;
  totals: AttendanceTotals;
  approval: ApprovalState;
  /** Entries in an approved pay run. */
  locked: number;
  /** What needs a look, the unapproved count left out (it has its own column). */
  warnings: number;
}

export interface TimesheetList extends Omit<PeriodFacts, "settings"> {
  branches: Array<{ _id: string; name: string }>;
  locationId: string | null;
  overtimeOn: boolean;
  rows: TimesheetRow[];
}

/** P35: someone's labour-law reminders for the period, from their entries and weeks. */
function labourOf(person: AttendancePerson, own: PersonAttendance, people: ReadonlyMap<string, LabourPerson>, settings: HrSettings): LabourWarning[] {
  const found = people.get(person._id);
  if (!found) return [];
  return timesheetLabourWarnings({ employeeId: person._id, person: found, entries: own.entries, weeks: own.summary.weeks, settings });
}

/** The people a viewer may see in a period, at a branch and by a name or number. */
async function periodPeople(scope: LocationScope, query: { from: string; to: string; locationId?: string; search?: string; employeeIds?: readonly string[] }) {
  if (query.locationId) {
    if (!isValidId(query.locationId)) throw invalidValueError("locationId");
    assertLocationAccess(scope, query.locationId);
  }
  const search = query.search?.trim();
  return attendancePeople(
    and(
      employeesInScope(scope),
      employedBetween(query.from, query.to),
      query.locationId ? employeesAt(query.locationId) : undefined,
      query.employeeIds ? inArray(employees._id, [...query.employeeIds]) : undefined,
      search ? or(ilike(employees.name, likeContains(search)), ilike(employees.code, likeContains(search))) : undefined,
    ),
  );
}

/** Attendance → Timesheets: everyone's period at a glance (§4.4). No period: the current monthly pay period. */
export async function listTimesheets(
  viewer: Pick<HrActor, "scope">,
  query: { from?: string; to?: string; locationId?: string; search?: string },
  now = new Date(),
): Promise<TimesheetList> {
  await assertHrOn();
  const { settings, ...facts } = await periodFacts(query, now);
  const people = await periodPeople(viewer.scope, { ...query, from: facts.from, to: facts.to });
  const attendance = await attendanceFor({ people, from: facts.from, to: facts.to, now, settings });
  const labourPeople = await labourPeopleOf(getDb(), labourHoursRulesOn(settings.labourRules) ? people.map((person) => person._id) : [], settings);
  const rows = people.map((person): TimesheetRow => {
    const own = attendance.get(person._id)!;
    const closed = own.entries.filter((entry) => entry.status === "closed").length;
    const labour = labourOf(person, own, labourPeople, settings);
    return {
      employeeId: person._id,
      code: person.code,
      name: person.name,
      jobTitle: person.jobTitle,
      departmentName: person.departmentName,
      homeLocationName: person.homeLocationName,
      totals: own.summary.totals,
      approval: approvalOf(own.summary.totals, closed),
      locked: own.entries.filter((entry) => entry.locked).length,
      warnings: own.summary.warnings.filter((warning) => warning.kind !== "unapproved").length + labour.length,
    };
  });
  return {
    ...facts,
    branches: await rosterBranches(viewer.scope),
    locationId: query.locationId ?? null,
    overtimeOn: settings.overtime.dailyAfterHours !== null || settings.overtime.weeklyAfterHours !== null,
    rows,
  };
}

export interface EmployeeTimesheet extends Omit<PeriodFacts, "settings"> {
  employee: { _id: string; code: string; name: string; jobTitle: string | null; homeLocationId: string; homeLocationName: string | null; status: string; overtimeEligible: boolean };
  timeZone: string;
  days: DayView[];
  weeks: WeekResult[];
  totals: AttendanceTotals;
  /** The attendance rules' warnings, then the labour-law reminders (P35). */
  warnings: Array<AttendanceWarning | LabourWarning>;
  entries: TimeEntryView[];
  approval: ApprovalState;
  overtimeOn: boolean;
  /** The branches an entry can be typed at: theirs that the viewer works at. */
  branches: Array<{ _id: string; name: string }>;
  /** HRM2 (Q13): the days forgiven, while the late rule is switched on; null when it is off. */
  waivers: TimesheetWaivers | null;
}

async function scopedPerson(scope: LocationScope, employeeId: string, executor: Executor = getDb()): Promise<AttendancePerson> {
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const [person] = await attendancePeople(and(eq(employees._id, employeeId), employeesInScope(scope)), executor, 1);
  if (!person) throw new NotFoundError("Employee");
  return person;
}

/** The branches someone works at: home first, then the others on their file. */
async function branchesOf(executor: Executor, person: Pick<AttendancePerson, "_id" | "homeLocationId">): Promise<string[]> {
  const rows = await executor.select({ locationId: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, person._id));
  return [person.homeLocationId, ...rows.map((row) => row.locationId)];
}

/** One person's period, day by day, with every entry (a timesheet, and their file's Time tab). */
export async function employeeTimesheet(
  viewer: Pick<HrActor, "scope">,
  input: { employeeId: string; from?: string; to?: string },
  now = new Date(),
): Promise<EmployeeTimesheet> {
  await assertHrOn();
  const { settings, ...facts } = await periodFacts(input, now);
  const person = await scopedPerson(viewer.scope, input.employeeId);
  const own = (await attendanceFor({ people: [person], from: facts.from, to: facts.to, now, settings })).get(person._id)!;
  const labour = labourOf(person, own, await labourPeopleOf(getDb(), labourHoursRulesOn(settings.labourRules) ? [person._id] : [], settings), settings);
  const theirs = new Set(await branchesOf(getDb(), person));
  const branches = (await rosterBranches(viewer.scope)).filter((branch) => settings.clockAnyBranch || theirs.has(branch._id));
  return {
    ...facts,
    employee: {
      _id: person._id,
      code: person.code,
      name: person.name,
      jobTitle: person.jobTitle,
      homeLocationId: person.homeLocationId,
      homeLocationName: person.homeLocationName,
      status: person.status,
      overtimeEligible: person.overtimeEligible,
    },
    timeZone: own.timeZone,
    days: own.summary.days.map(dayView),
    weeks: own.summary.weeks,
    totals: own.summary.totals,
    warnings: [...own.summary.warnings, ...labour],
    entries: own.entries,
    approval: approvalOf(own.summary.totals, own.entries.filter((entry) => entry.status === "closed").length),
    overtimeOn: settings.overtime.dailyAfterHours !== null || settings.overtime.weeklyAfterHours !== null,
    branches,
    waivers: hrFeatureOn(settings, "lateRule") ? await timesheetWaivers(getDb(), person._id, facts.from, facts.to) : null,
  };
}

/** The timesheet file's people (lib/hr/timesheet-export.ts): everyone listed, or one person. */
export async function timesheetFileData(
  viewer: Pick<HrActor, "scope">,
  query: { from?: string; to?: string; locationId?: string; search?: string; employeeId?: string },
  now = new Date(),
): Promise<{ from: string; to: string; overtimeOn: boolean; branchName: string | null; people: TimesheetFilePerson[] }> {
  await assertHrOn();
  const { settings, from, to } = await periodFacts(query, now);
  const people = query.employeeId
    ? [await scopedPerson(viewer.scope, query.employeeId)]
    : await periodPeople(viewer.scope, { ...query, from, to });
  const attendance = await attendanceFor({ people, from, to, now, settings });
  const branchName = query.locationId ? ((await rosterBranches(viewer.scope)).find((branch) => branch._id === query.locationId)?.name ?? null) : null;
  return {
    from,
    to,
    overtimeOn: settings.overtime.dailyAfterHours !== null || settings.overtime.weeklyAfterHours !== null,
    branchName,
    people: people.map((person) => {
      const own = attendance.get(person._id)!;
      return {
        employee: { code: person.code, name: person.name, homeLocationName: person.homeLocationName },
        days: own.summary.days.map(dayView),
        weeks: own.summary.weeks,
        totals: own.summary.totals,
        entries: own.entries,
      };
    }),
  };
}

// ── Writing ─────────────────────────────────────────────────────────────────

type Actor = Pick<HrActor, "id" | "name" | "scope" | "audit">;
type Breaks = ReadonlyArray<{ startsAt: Date; endsAt: Date | null }>;

/** What the Activity log keeps of an entry: its day, branch, times and breaks (no pay). */
function entrySnapshot(entry: { day: string; locationId: string; clockInAt: Date; clockOutAt: Date | null; status: string; breaks: Breaks; unconfirmed: boolean }) {
  return {
    day: entry.day,
    locationId: entry.locationId,
    clockInAt: entry.clockInAt.toISOString(),
    clockOutAt: entry.clockOutAt?.toISOString() ?? null,
    status: entry.status,
    breaks: entry.breaks.map((span) => `${span.startsAt.toISOString()}–${span.endsAt?.toISOString() ?? ""}`),
    unconfirmed: entry.unconfirmed,
  };
}

/** The person's other entries a typed time could collide with: a day either side. */
async function otherEntries(tx: Tx, employeeId: string, from: Date, to: Date, exceptId: string | null, settings: HrSettings, now: Date) {
  const day = 24 * 60 * 60_000;
  const rows = await tx
    .select({ _id: hrTimeEntries._id, clockInAt: hrTimeEntries.clockInAt, clockOutAt: hrTimeEntries.clockOutAt, status: hrTimeEntries.status, day: hrTimeEntries.day, locationId: hrTimeEntries.locationId })
    .from(hrTimeEntries)
    .where(
      and(
        eq(hrTimeEntries.employeeId, employeeId),
        exceptId ? ne(hrTimeEntries._id, exceptId) : undefined,
        lt(hrTimeEntries.clockInAt, new Date(to.getTime() + day)),
        or(isNull(hrTimeEntries.clockOutAt), gt(hrTimeEntries.clockOutAt, new Date(from.getTime() - day))),
      ),
    );
  const rules = attendanceRulesOf(settings);
  const others = [];
  for (const row of rows) {
    const zone = await branchTimeZone(row.locationId);
    others.push({ id: row._id, clockInAt: row.clockInAt, clockOutAt: row.clockOutAt, open: row.status === "open" && !isMissingOut(row, now, hrDay(now, zone), rules) });
  }
  return others;
}

/** The published shift a typed entry belongs to (§4.3 step 6). */
async function shiftFor(tx: Tx, employeeId: string, locationId: string, clockInAt: Date, clockOutAt: Date | null): Promise<string | null> {
  const day = 24 * 60 * 60_000;
  const shifts = await tx
    .select({ id: hrShifts._id, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
    .from(hrShifts)
    .where(
      and(
        eq(hrShifts.employeeId, employeeId),
        eq(hrShifts.locationId, locationId),
        eq(hrShifts.status, "published"),
        gt(hrShifts.endsAt, new Date(clockInAt.getTime() - day)),
        lt(hrShifts.startsAt, new Date(clockInAt.getTime() + day)),
      ),
    )
    .orderBy(asc(hrShifts.startsAt));
  return matchShift(shifts, clockInAt, clockOutAt)?.id ?? null;
}

/** P16: refuses a day an approved pay run paid. */
async function assertDayOpen(tx: Tx, employeeId: string, day: string): Promise<void> {
  const payRun = await payRunLockFor(tx, employeeId, day, day);
  if (payRun) throw lockedError(payRun);
}

/** The checks a typed entry passes: its times, the person's employment and branches, and the pay-run lock. */
async function checkTyped(
  tx: Tx,
  input: { person: AttendancePerson; locationId: string; clockInAt: Date; clockOutAt: Date | null; breaks: Breaks; exceptId: string | null; settings: HrSettings; now: Date },
): Promise<string> {
  const { person } = input;
  const zone = await branchTimeZone(input.locationId);
  const day = hrDay(input.clockInAt, zone);
  const problems = entryProblems({
    clockInAt: input.clockInAt,
    clockOutAt: input.clockOutAt,
    breaks: input.breaks,
    others: await otherEntries(tx, person._id, input.clockInAt, input.clockOutAt ?? input.now, input.exceptId, input.settings, input.now),
    now: input.now,
  });
  if (day < person.hireDate || (person.endDate && day > person.endDate)) problems.push({ kind: "not_employed", params: { day } });
  if (!input.settings.clockAnyBranch && !(await branchesOf(tx, person)).includes(input.locationId)) problems.push({ kind: "not_their_branch", params: {} });
  if (problems.length > 0) throw problemsError(problems);
  await assertDayOpen(tx, person._id, day);
  return day;
}

/** One person's entries one at a time, with the clock (lib/hr/time-clock.ts takes the same lock). */
async function lockPerson(tx: Tx, employeeId: string): Promise<void> {
  await tx.select({ _id: employees._id }).from(employees).where(eq(employees._id, employeeId)).for("update");
}

function sameBreaks(a: Breaks, b: Breaks): boolean {
  const key = (spans: Breaks) =>
    [...spans]
      .sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())
      .map((span) => `${span.startsAt.getTime()}-${span.endsAt?.getTime() ?? ""}`)
      .join(",");
  return key(a) === key(b);
}

const toBreaks = (spans: ReadonlyArray<{ startsAt: string; endsAt: string | null }> | undefined): Breaks | undefined =>
  spans?.map((span) => ({ startsAt: new Date(span.startsAt), endsAt: span.endsAt ? new Date(span.endsAt) : null }));

async function viewOf(id: string, now: Date): Promise<TimeEntryView> {
  const entry = await loadEntry(getDb(), id);
  if (!entry) throw new NotFoundError("Time entry");
  const settings = normalizeHrSettings((await getSettingsLean()).hr);
  return entryView(entry, settings, await branchTimeZone(entry.locationId), now);
}

/** Types an entry by hand (P16): a clock in and out, its breaks, and why. */
export async function addTimeEntry(actor: Actor, input: TimeEntryCreateInput, now = new Date()): Promise<TimeEntryView> {
  assertReason(input.reason);
  const stored = await getSettingsLean();
  await assertHrOn(stored);
  const settings = normalizeHrSettings(stored.hr);
  const person = await scopedPerson(actor.scope, input.employeeId);
  assertLocationAccess(actor.scope, input.locationId);
  const clockInAt = new Date(input.clockInAt);
  const clockOutAt = new Date(input.clockOutAt);
  const breaks = toBreaks(input.breaks) ?? [];

  const created = await withTransaction("hr.timesheet.add", async (tx) => {
    await lockPerson(tx, person._id);
    const day = await checkTyped(tx, { person, locationId: input.locationId, clockInAt, clockOutAt, breaks, exceptId: null, settings, now });
    const [entry] = await tx
      .insert(hrTimeEntries)
      .values({
        employeeId: person._id,
        locationId: input.locationId,
        day,
        clockInAt,
        clockOutAt,
        status: "closed",
        inSource: "manual",
        outSource: "manual",
        shiftId: await shiftFor(tx, person._id, input.locationId, clockInAt, clockOutAt),
        inByUserId: actor.id,
        inByName: actor.name,
        outByUserId: actor.id,
        outByName: actor.name,
        note: input.reason,
      })
      .returning();
    if (breaks.length > 0) await tx.insert(hrTimeBreaks).values(breaks.map((span) => ({ timeEntryId: entry!._id, startsAt: span.startsAt, endsAt: span.endsAt, source: "manual" as const })));
    return { ...entry!, breaks };
  });

  await audit(actor.audit, {
    action: "CREATE",
    resource: "timeEntry",
    resourceId: created._id,
    resourceName: `${person.code} ${person.name}`,
    changes: { after: { ...entrySnapshot(created), reason: input.reason }, summary: `Time entry added by hand for ${created.day}: ${input.reason}` },
    metadata: { employeeId: person._id, locationId: input.locationId },
  });
  return viewOf(created._id, now);
}

/**
 * Changes an entry by hand (P16): its times, breaks or branch, and why. An
 * entry with its clock out missing is fixed by giving one; an entry still
 * open at the till may keep running. Takes its approval off.
 */
export async function updateTimeEntry(actor: Actor, id: string, input: TimeEntryUpdateInput, now = new Date()): Promise<TimeEntryView> {
  assertReason(input.reason);
  const stored = await getSettingsLean();
  await assertHrOn(stored);
  const settings = normalizeHrSettings(stored.hr);
  const current = await loadEntry(getDb(), id);
  if (!current) throw new NotFoundError("Time entry");
  const person = await scopedPerson(actor.scope, current.employeeId);
  if (!canAccessLocation(actor.scope, current.locationId)) throw new NotFoundError("Time entry");
  const locationId = input.locationId ?? current.locationId;
  assertLocationAccess(actor.scope, locationId);

  const outcome = await withTransaction("hr.timesheet.update", async (tx) => {
    await lockPerson(tx, person._id);
    const [row] = await tx.select().from(hrTimeEntries).where(eq(hrTimeEntries._id, id)).limit(1);
    if (!row) throw new NotFoundError("Time entry");
    if (row.payRunId) throw lockedError(null);
    if (row.version !== input.version) throw new ConflictError("Someone else changed this entry. Reload the timesheet and try again");
    await assertDayOpen(tx, person._id, row.day);

    const clockInAt = input.clockInAt ? new Date(input.clockInAt) : row.clockInAt;
    const clockOutAt = input.clockOutAt === undefined ? row.clockOutAt : input.clockOutAt === null ? null : new Date(input.clockOutAt);
    // A closed entry keeps a clock out; only one still open at the till may run on.
    if (!clockOutAt && row.status === "closed") throw problemsError([{ kind: "out_before_in", params: {} }]);
    const breaks = toBreaks(input.breaks) ?? current.breaks;
    const day = await checkTyped(tx, { person, locationId, clockInAt, clockOutAt, breaks, exceptId: id, settings, now });
    const status = clockOutAt ? "closed" : row.status;
    const closing = clockOutAt !== null && row.clockOutAt === null;
    const [after] = await tx
      .update(hrTimeEntries)
      .set({
        locationId,
        day,
        clockInAt,
        clockOutAt,
        status,
        outSource: clockOutAt ? (closing ? "manual" : (row.outSource ?? "manual")) : null,
        ...(closing ? { outByUserId: actor.id, outByName: actor.name } : {}),
        shiftId: await shiftFor(tx, person._id, locationId, clockInAt, clockOutAt),
        edited: true,
        note: input.reason,
        approvedAt: null,
        approvedByUserId: null,
        approvedByName: null,
        version: sql`${hrTimeEntries.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(hrTimeEntries._id, id), eq(hrTimeEntries.version, input.version)))
      .returning();
    if (!after) throw new ConflictError("Someone else changed this entry. Reload the timesheet and try again");
    if (!sameBreaks(breaks, current.breaks)) {
      await tx.delete(hrTimeBreaks).where(eq(hrTimeBreaks.timeEntryId, id));
      if (breaks.length > 0) await tx.insert(hrTimeBreaks).values(breaks.map((span) => ({ timeEntryId: id, startsAt: span.startsAt, endsAt: span.endsAt, source: "manual" as const })));
    }
    return { before: { ...row, breaks: current.breaks }, after: { ...after, breaks }, wasApproved: row.approvedAt !== null };
  });

  await audit(actor.audit, {
    action: "UPDATE",
    resource: "timeEntry",
    resourceId: id,
    resourceName: `${person.code} ${person.name}`,
    changes: {
      before: entrySnapshot(outcome.before),
      after: { ...entrySnapshot(outcome.after), reason: input.reason },
      summary: `Time entry for ${outcome.after.day} changed by hand${outcome.wasApproved ? " (its approval taken off)" : ""}: ${input.reason}`,
    },
    metadata: { employeeId: person._id, locationId },
  });
  return viewOf(id, now);
}

/** Takes an entry out (one typed by mistake, or a clock in in error), saying why. */
export async function deleteTimeEntry(actor: Actor, id: string, input: { version: number; reason: string }): Promise<void> {
  assertReason(input.reason);
  await assertHrOn();
  const current = await loadEntry(getDb(), id);
  if (!current) throw new NotFoundError("Time entry");
  const person = await scopedPerson(actor.scope, current.employeeId);
  if (!canAccessLocation(actor.scope, current.locationId)) throw new NotFoundError("Time entry");
  await withTransaction("hr.timesheet.delete", async (tx) => {
    await lockPerson(tx, person._id);
    const [row] = await tx.select().from(hrTimeEntries).where(eq(hrTimeEntries._id, id)).limit(1);
    if (!row) throw new NotFoundError("Time entry");
    if (row.payRunId) throw lockedError(null);
    if (row.version !== input.version) throw new ConflictError("Someone else changed this entry. Reload the timesheet and try again");
    await assertDayOpen(tx, person._id, row.day);
    await tx.delete(hrTimeEntries).where(and(eq(hrTimeEntries._id, id), eq(hrTimeEntries.version, input.version)));
  });
  await audit(actor.audit, {
    action: "DELETE",
    resource: "timeEntry",
    resourceId: id,
    resourceName: `${person.code} ${person.name}`,
    changes: { before: { ...entrySnapshot(current), reason: input.reason }, summary: `Time entry for ${current.day} taken out: ${input.reason}` },
    metadata: { employeeId: person._id, locationId: current.locationId },
  });
}

/**
 * A manager confirms offline entries (P11): those still unconfirmed, of
 * people they may see, at their branches, in no approved pay run. Any other
 * id is passed over and counted.
 */
export async function confirmTimeEntries(actor: Actor, entryIds: readonly string[], now = new Date()): Promise<{ confirmed: number; skipped: number }> {
  await assertHrOn();
  const ids = [...new Set(entryIds.filter(isValidId))];
  if (ids.length === 0) return { confirmed: 0, skipped: entryIds.length };
  const branches = actor.scope.locationIds;
  const confirmed = await getDb()
    .update(hrTimeEntries)
    .set({ unconfirmed: false, confirmedAt: now, confirmedByUserId: actor.id, confirmedByName: actor.name, version: sql`${hrTimeEntries.version} + 1`, updatedAt: now })
    .where(
      and(
        inArray(hrTimeEntries._id, ids),
        eq(hrTimeEntries.unconfirmed, true),
        isNull(hrTimeEntries.payRunId),
        branches === null ? undefined : inArray(hrTimeEntries.locationId, [...branches]),
        inArray(hrTimeEntries.employeeId, getDb().select({ _id: employees._id }).from(employees).where(employeesInScope(actor.scope))),
      ),
    )
    .returning({ _id: hrTimeEntries._id, day: hrTimeEntries.day, employeeId: hrTimeEntries.employeeId, clockInAt: hrTimeEntries.clockInAt, locationId: hrTimeEntries.locationId });
  if (confirmed.length > 0) {
    const names = new Map((await attendancePeople(inArray(employees._id, [...new Set(confirmed.map((row) => row.employeeId))]))).map((person) => [person._id, `${person.code} ${person.name}`]));
    for (const row of confirmed) {
      await audit(actor.audit, {
        action: "STATUS_CHANGE",
        resource: "timeEntry",
        resourceId: row._id,
        resourceName: names.get(row.employeeId),
        changes: { before: { unconfirmed: true }, after: { unconfirmed: false, clockInAt: row.clockInAt.toISOString() }, summary: `Offline time entry for ${row.day} confirmed` },
        metadata: { employeeId: row.employeeId, locationId: row.locationId },
      });
    }
  }
  return { confirmed: confirmed.length, skipped: entryIds.length - confirmed.length };
}

export interface ApproveResult {
  approved: number;
  people: number;
  /** What was left unapproved and why, as `{ kind, params }`. */
  skipped: AttendanceWarning[];
}

/**
 * Approves a period's hours (P16): every closed, confirmed entry of the
 * period not yet approved and in no pay run, for the people named or
 * everyone the viewer may see (at the branch, when one is given). Entries
 * with their clock out missing, still open or still unconfirmed stay as they
 * are and are counted. One Activity log row a person.
 */
export async function approveTimesheets(
  actor: Actor,
  input: { from: string; to: string; employeeIds?: readonly string[]; locationId?: string },
  now = new Date(),
): Promise<ApproveResult> {
  await assertHrOn();
  if (!isDay(input.from) || !isDay(input.to) || input.to < input.from) throw invalidValueError("to");
  const people = await periodPeople(actor.scope, { from: input.from, to: input.to, locationId: input.locationId, employeeIds: input.employeeIds });
  if (people.length === 0) return { approved: 0, people: 0, skipped: [] };
  const ids = people.map((person) => person._id);
  const branches = actor.scope.locationIds;
  const inPeriod = and(
    inArray(hrTimeEntries.employeeId, ids),
    gte(hrTimeEntries.day, input.from),
    lte(hrTimeEntries.day, input.to),
    branches === null ? undefined : inArray(hrTimeEntries.locationId, [...branches]),
  );

  const approved = await withTransaction("hr.timesheet.approve", async (tx) =>
    tx
      .update(hrTimeEntries)
      .set({ approvedAt: now, approvedByUserId: actor.id, approvedByName: actor.name, version: sql`${hrTimeEntries.version} + 1`, updatedAt: now })
      .where(and(inPeriod, eq(hrTimeEntries.status, "closed"), eq(hrTimeEntries.unconfirmed, false), isNull(hrTimeEntries.approvedAt), isNull(hrTimeEntries.payRunId)))
      .returning({ employeeId: hrTimeEntries.employeeId }),
  );

  const left = await getDb()
    .select({ status: hrTimeEntries.status, unconfirmed: hrTimeEntries.unconfirmed, count: sql<number>`count(*)::int` })
    .from(hrTimeEntries)
    .where(and(inPeriod, isNull(hrTimeEntries.approvedAt), isNull(hrTimeEntries.payRunId)))
    .groupBy(hrTimeEntries.status, hrTimeEntries.unconfirmed);
  const countOf = (pick: (row: (typeof left)[number]) => boolean) => left.filter(pick).reduce((sum, row) => sum + row.count, 0);
  const skipped: AttendanceWarning[] = [];
  const missing = countOf((row) => row.status === "missing_out");
  const open = countOf((row) => row.status === "open");
  const unconfirmed = countOf((row) => row.status === "closed" && row.unconfirmed);
  if (missing > 0) skipped.push({ kind: "missing_clock_out", params: { count: missing } });
  if (open > 0) skipped.push({ kind: "still_open", params: { count: open } });
  if (unconfirmed > 0) skipped.push({ kind: "unconfirmed", params: { count: unconfirmed } });

  const byPerson = new Map<string, number>();
  for (const row of approved) byPerson.set(row.employeeId, (byPerson.get(row.employeeId) ?? 0) + 1);
  for (const person of people) {
    const entries = byPerson.get(person._id);
    if (!entries) continue;
    await audit(actor.audit, {
      action: "APPROVAL",
      resource: "timesheet",
      resourceId: person._id,
      resourceName: `${person.code} ${person.name}`,
      changes: {
        after: { from: input.from, to: input.to, entries },
        summary: `Timesheet approved, ${input.from} to ${input.to}: ${entries} ${entries === 1 ? "entry" : "entries"}`,
      },
      metadata: { employeeId: person._id, ...(input.locationId ? { locationId: input.locationId } : {}) },
    });
  }
  return { approved: approved.length, people: byPerson.size, skipped };
}
