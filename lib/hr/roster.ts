import "server-only";

import { and, asc, eq, gte, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { assertLocationAccess, canAccessLocation, scopeOf, type LocationScope, type ScopedUser } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { ConflictError, NotFoundError, ValidationError, invalidValueError } from "@/lib/api/errors";
import { addDays, businessMinuteOfDay, isDay } from "@/lib/dates/business-time";
import { approvedUnavailable } from "@/lib/hr/availability";
import { windowsByDay } from "@/lib/hr/availability-rules";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { notifyRosterPublished, notifyShiftChanged } from "@/lib/hr/hr-notices";
import { daysBetween, hrDay, weekDays } from "@/lib/hr/hr-time";
import { rosterLabourIssues, type LabourCandidate } from "@/lib/hr/labour-checks";
import { branchTimeZones, businessTimeZone } from "@/lib/hr/hr-time-server";
import type { HrColour, ShiftStatus } from "@/lib/hr/hr-values";
import {
  MAX_BREAK_MINUTES,
  MINUTES_PER_DAY,
  SHIFT_LABEL_MAX,
  SHIFT_NOTE_MAX,
  breakStartsAt,
  checkShifts,
  copySkipReason,
  shiftMinutes,
  shiftTimes,
  shiftTimesProblem,
  type CheckEmployee,
  type CheckShift,
  type CopySkipReason,
  type RosterCheck,
} from "@/lib/hr/roster-rules";
import { listShiftTemplates, type ShiftTemplateRow } from "@/lib/hr/shift-templates";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeAvailability, employeeLocations, employees, hrHolidays, hrLeaveRequests, hrLeaveTypes, hrShifts, hrShiftTemplates, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The roster (docs/HRM_PLAN.md P17, §4.5): a branch's week of shifts, one row
 * per person who works there, one column per day.
 *
 * - A shift is made as a draft. Drafts are seen by those who plan the roster
 *   (`hr.manage_roster`) and by nobody else; a person hears of their shifts
 *   only when the week is published.
 * - "Copy last week" makes drafts only, leaving out whoever has left by then,
 *   is on leave that day, or already has that shift.
 * - "Publish" publishes every draft of the week at once, after the check of
 *   roster-rules.ts: an overlap blocks it, everything else is a warning. Then
 *   `notifyRosterPublished`.
 * - A published shift changed or cancelled stays on the record (version + 1,
 *   or `cancelled`) and its person hears (`notifyShiftChanged`); a draft
 *   cancelled is simply deleted, nobody having seen it.
 * - `publishedShiftsFor` is how the other tabs read the roster (attendance,
 *   My work, leave, reports): published shifts only.
 *
 * A branch-bound viewer works only at their branches (`scopeOf`). Times are
 * instants; days and minutes are read on the branch's clock (hr-time.ts).
 */

/** Who is asking: the signed-in person's id, name, scope and keys. */
export interface RosterViewer extends ScopedUser {
  id: string;
  name: string;
  permissions: readonly string[];
}

/** A shift as the screens read it; instants as ISO strings. */
export interface RosterShiftRow {
  _id: string;
  locationId: string;
  employeeId: string;
  day: string;
  startsAt: string;
  endsAt: string;
  breakMinutes: number;
  /** When the break starts (null: not placed). */
  breakStartsAt: string | null;
  templateId: string | null;
  colour: HrColour;
  label: string | null;
  note: string | null;
  status: ShiftStatus;
  publishedAt: string | null;
  publishedByName: string | null;
  version: number;
}

export interface RosterEmployee {
  _id: string;
  code: string;
  name: string;
  jobTitle: string | null;
  /** This branch is their home branch. */
  isHome: boolean;
  status: "active" | "ended";
  hireDate: string;
  endDate: string | null;
}

/** A day of approved leave inside the week, for the grid's cell. */
export interface RosterLeaveDay {
  employeeId: string;
  day: string;
  typeName: string;
  colour: HrColour;
}

export interface RosterWeek {
  branches: Array<{ _id: string; name: string }>;
  locationId: string | null;
  timeZone: string;
  today: string;
  weekStart: string;
  days: string[];
  employees: RosterEmployee[];
  shifts: RosterShiftRow[];
  leave: RosterLeaveDay[];
  holidays: Array<{ day: string; name: string }>;
  templates: ShiftTemplateRow[];
  /** Drafts of the week not yet published (0 for a viewer who cannot see drafts). */
  drafts: number;
  canManage: boolean;
  /**
   * HRM2 (docs/HRM2_PLAN.md §4.16): the approved availability windows in
   * force each day of the week, for the cells' yellow mark; only while
   * availability is switched on.
   */
  availability?: RosterAvailabilityDay[];
}

/** An approved availability window on one day of the roster's week. */
export interface RosterAvailabilityDay {
  employeeId: string;
  day: string;
  kind: "unavailable" | "prefer";
  fromMinute: number | null;
  toMinute: number | null;
  note: string | null;
}

/** What a shift is made from: times typed as minutes of its first day, on the branch's clock. */
export interface ShiftInput {
  locationId: string;
  employeeId: string;
  day: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
  /** The minute of the day the break starts (null or none: not placed; it then blocks no booking). */
  breakStartMinute?: number | null;
  templateId?: string | null;
  label?: string | null;
  note?: string | null;
}

export type ShiftChanges = Partial<Omit<ShiftInput, "locationId">> & { version: number };

const ROW = {
  _id: hrShifts._id,
  locationId: hrShifts.locationId,
  employeeId: hrShifts.employeeId,
  day: hrShifts.day,
  startsAt: hrShifts.startsAt,
  endsAt: hrShifts.endsAt,
  breakMinutes: hrShifts.breakMinutes,
  breakStartsAt: hrShifts.breakStartsAt,
  templateId: hrShifts.templateId,
  colour: hrShiftTemplates.colour,
  label: hrShifts.label,
  note: hrShifts.note,
  status: hrShifts.status,
  publishedAt: hrShifts.publishedAt,
  publishedByName: hrShifts.publishedByName,
  version: hrShifts.version,
};

type ShiftRecord = {
  _id: string;
  locationId: string;
  employeeId: string;
  day: string;
  startsAt: Date;
  endsAt: Date;
  breakMinutes: number;
  breakStartsAt: Date | null;
  templateId: string | null;
  colour: HrColour | null;
  label: string | null;
  note: string | null;
  status: ShiftStatus;
  publishedAt: Date | null;
  publishedByName: string | null;
  version: number;
};

function toRow(record: ShiftRecord): RosterShiftRow {
  return {
    ...record,
    colour: record.colour ?? "gray",
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    breakStartsAt: record.breakStartsAt?.toISOString() ?? null,
    publishedAt: record.publishedAt?.toISOString() ?? null,
  };
}

function shiftsWithTemplate(executor: Executor) {
  return executor.select(ROW).from(hrShifts).leftJoin(hrShiftTemplates, eq(hrShiftTemplates._id, hrShifts.templateId));
}

async function shiftById(executor: Executor, id: string, forUpdate = false): Promise<ShiftRecord | null> {
  if (!isValidId(id)) return null;
  if (forUpdate) {
    // Locks the shift alone; the template's colour is read after.
    const [locked] = await executor.select({ _id: hrShifts._id }).from(hrShifts).where(eq(hrShifts._id, id)).for("update");
    if (!locked) return null;
  }
  const [row] = await shiftsWithTemplate(executor).where(eq(hrShifts._id, id)).limit(1);
  return row ?? null;
}

const mayManage = (viewer: RosterViewer) => hasPermission(viewer.permissions, "hr.manage_roster");

/** The active branches the viewer works at: the default first, then by name. */
export async function rosterBranches(scope: LocationScope): Promise<Array<{ _id: string; name: string }>> {
  const rows = await getDb()
    .select({ _id: locations._id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.isActive, true), scope.locationIds === null ? undefined : inArray(locations._id, [...scope.locationIds])))
    .orderBy(sql`${locations.isDefault} desc`, asc(locations.name));
  return rows;
}

async function requireBranch(scope: LocationScope, locationId: string): Promise<{ _id: string; name: string }> {
  if (!isValidId(locationId)) throw invalidValueError("locationId");
  assertLocationAccess(scope, locationId);
  const [branch] = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch) throw new NotFoundError("Branch");
  return branch;
}

/** The week of `day` at a branch: its seven days on the branch's clock, the week starting on Settings → HR's day (P18). */
async function weekAt(locationId: string, day: string | undefined): Promise<{ timeZone: string; today: string; days: string[] }> {
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const timeZone = (await branchTimeZones([locationId], settings)).get(locationId) ?? (await businessTimeZone(settings));
  const today = hrDay(new Date(), timeZone);
  if (day !== undefined && !isDay(day)) throw invalidValueError("week");
  return { timeZone, today, days: weekDays(day ?? today, hr.weekStartsOn) };
}

// ---------------------------------------------------------------------------
// Reading

/**
 * One branch's week (§4.5): the people who work there (home or another of
 * their branches, employed some day of the week, plus anyone with a shift
 * there that week), the shifts, the approved leave and the holidays. Drafts
 * only for a viewer who plans the roster. No branch given: the viewer's first.
 */
export async function rosterWeek(viewer: RosterViewer, input: { locationId?: string; day?: string }): Promise<RosterWeek> {
  const scope = scopeOf(viewer);
  const branches = await rosterBranches(scope);
  const canManage = mayManage(viewer);
  const locationId = input.locationId ?? branches[0]?._id ?? null;
  if (!locationId) {
    const timeZone = await businessTimeZone();
    const today = hrDay(new Date(), timeZone);
    const days = weekDays(input.day && isDay(input.day) ? input.day : today, normalizeHrSettings((await getSettingsLean()).hr).weekStartsOn);
    return { branches, locationId: null, timeZone, today, weekStart: days[0]!, days, employees: [], shifts: [], leave: [], holidays: [], templates: [], drafts: 0, canManage };
  }
  await requireBranch(scope, locationId);
  const { timeZone, today, days } = await weekAt(locationId, input.day);
  const first = days[0]!;
  const last = days[6]!;
  const db = getDb();

  const shiftRows = await shiftsWithTemplate(db)
    .where(
      and(
        eq(hrShifts.locationId, locationId),
        gte(hrShifts.day, first),
        lte(hrShifts.day, last),
        canManage ? ne(hrShifts.status, "cancelled") : eq(hrShifts.status, "published"),
      ),
    )
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));

  const assigned = db.select({ id: employeeLocations.employeeId }).from(employeeLocations).where(eq(employeeLocations.locationId, locationId));
  const onRoster = [...new Set(shiftRows.map((row) => row.employeeId))];
  const employed = and(
    or(eq(employees.homeLocationId, locationId), inArray(employees._id, assigned)),
    lte(employees.hireDate, last),
    or(eq(employees.status, "active"), gte(employees.endDate, first)),
  );
  const people = await db
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      jobTitle: employees.jobTitle,
      homeLocationId: employees.homeLocationId,
      status: employees.status,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
    })
    .from(employees)
    .where(onRoster.length > 0 ? or(employed, inArray(employees._id, onRoster)) : employed)
    .orderBy(asc(employees.name), asc(employees.code));
  const ids = people.map((person) => person._id);

  const leave = ids.length > 0 ? await approvedLeave(db, ids, first, last) : [];
  const leaveDays: RosterLeaveDay[] = leave.flatMap((entry) =>
    daysBetween(entry.fromDay < first ? first : entry.fromDay, entry.toDay > last ? last : entry.toDay).map((day) => ({
      employeeId: entry.employeeId,
      day,
      typeName: entry.typeName,
      colour: entry.colour,
    })),
  );
  const holidays = await holidaysBetween(db, first, last, [locationId]);
  const availability = ids.length > 0 && hrFeatureOn((await getSettingsLean()).hr, "availability") ? await weekAvailability(db, ids, days) : undefined;

  return {
    branches,
    locationId,
    timeZone,
    today,
    weekStart: first,
    days,
    employees: people.map(({ homeLocationId, ...person }) => ({ ...person, isHome: homeLocationId === locationId })),
    shifts: shiftRows.map(toRow),
    leave: leaveDays,
    holidays: holidays.map(({ day, name }) => ({ day, name })),
    templates: await listShiftTemplates(),
    drafts: shiftRows.filter((row) => row.status === "draft").length,
    canManage,
    ...(availability ? { availability } : {}),
  };
}

/** The approved availability windows (cannot work and prefer) of these people on each day of the week (HRM2 §4.16). */
async function weekAvailability(executor: Executor, employeeIds: readonly string[], days: readonly string[]): Promise<RosterAvailabilityDay[]> {
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const rows = await executor
    .select({
      employeeId: employeeAvailability.employeeId,
      weekday: employeeAvailability.weekday,
      day: employeeAvailability.day,
      fromMinute: employeeAvailability.fromMinute,
      toMinute: employeeAvailability.toMinute,
      fromDay: employeeAvailability.fromDay,
      toDay: employeeAvailability.toDay,
      kind: employeeAvailability.kind,
      note: employeeAvailability.note,
    })
    .from(employeeAvailability)
    .where(
      and(
        inArray(employeeAvailability.employeeId, [...employeeIds]),
        eq(employeeAvailability.status, "approved"),
        or(
          and(gte(employeeAvailability.day, first), lte(employeeAvailability.day, last)),
          and(
            sql`${employeeAvailability.weekday} is not null`,
            or(sql`${employeeAvailability.fromDay} is null`, lte(employeeAvailability.fromDay, last)),
            or(sql`${employeeAvailability.toDay} is null`, gte(employeeAvailability.toDay, first)),
          ),
        ),
      ),
    );
  return windowsByDay(rows, days).map(({ day, window }) => ({
    employeeId: window.employeeId,
    day,
    kind: window.kind,
    fromMinute: window.fromMinute,
    toMinute: window.toMinute,
    note: window.note,
  }));
}

async function approvedLeave(executor: Executor, employeeIds: readonly string[], from: string, to: string) {
  return executor
    .select({
      employeeId: hrLeaveRequests.employeeId,
      fromDay: hrLeaveRequests.fromDay,
      toDay: hrLeaveRequests.toDay,
      typeName: hrLeaveTypes.name,
      colour: hrLeaveTypes.colour,
    })
    .from(hrLeaveRequests)
    .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
    .where(
      and(
        inArray(hrLeaveRequests.employeeId, [...employeeIds]),
        eq(hrLeaveRequests.status, "approved"),
        lte(hrLeaveRequests.fromDay, to),
        gte(hrLeaveRequests.toDay, from),
      ),
    );
}

async function holidaysBetween(executor: Executor, from: string, to: string, locationIds: readonly string[]) {
  const branch: SQL | undefined =
    locationIds.length > 0 ? or(sql`${hrHolidays.locationId} is null`, inArray(hrHolidays.locationId, [...locationIds])) : undefined;
  return executor
    .select({ day: hrHolidays.day, name: hrHolidays.name, locationId: hrHolidays.locationId })
    .from(hrHolidays)
    .where(and(gte(hrHolidays.day, from), lte(hrHolidays.day, to), branch))
    .orderBy(asc(hrHolidays.day));
}

/** A published shift as the other tabs read it (§4.5). */
export interface PublishedShift {
  _id: string;
  employeeId: string;
  locationId: string;
  day: string;
  startsAt: Date;
  endsAt: Date;
  breakMinutes: number;
  templateId: string | null;
  label: string | null;
  version: number;
}

/**
 * The published shifts of these people whose day falls from `from` to `to`
 * (both included), by start: what attendance matches a clock-in against,
 * what My work shows, what leave and the reports compare with. Drafts and
 * cancelled shifts are never in it. No scope: the caller has already decided
 * whose shifts it may read; `locationIds` narrows it to some branches.
 */
export async function publishedShiftsFor(
  input: { employeeIds: readonly string[]; from: string; to: string; locationIds?: readonly string[] },
  executor: Executor = getDb(),
): Promise<PublishedShift[]> {
  const ids = [...new Set(input.employeeIds.filter(isValidId))];
  if (ids.length === 0 || !isDay(input.from) || !isDay(input.to) || input.to < input.from) return [];
  const branches = input.locationIds?.filter(isValidId);
  if (branches && branches.length === 0) return [];
  return executor
    .select({
      _id: hrShifts._id,
      employeeId: hrShifts.employeeId,
      locationId: hrShifts.locationId,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      breakMinutes: hrShifts.breakMinutes,
      templateId: hrShifts.templateId,
      label: hrShifts.label,
      version: hrShifts.version,
    })
    .from(hrShifts)
    .where(
      and(
        inArray(hrShifts.employeeId, ids),
        eq(hrShifts.status, "published"),
        gte(hrShifts.day, input.from),
        lte(hrShifts.day, input.to),
        branches ? inArray(hrShifts.locationId, branches) : undefined,
      ),
    )
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
}

/** An employee's shifts on their file's Shifts tab, at the branches the viewer works at. */
export interface EmployeeShiftRow extends RosterShiftRow {
  branchName: string;
  timeZone: string;
}

/**
 * One person's shifts from `from` to `to`; no period: this week and the three
 * after, on their home branch's clock. Answers the period read, today and the
 * week's first day there, for the screen's period presets.
 */
export async function employeeShifts(
  viewer: RosterViewer,
  input: { employeeId: string; from?: string; to?: string },
): Promise<{
  employee: { _id: string; code: string; name: string };
  from: string;
  to: string;
  today: string;
  weekStart: string;
  shifts: EmployeeShiftRow[];
}> {
  if (!isValidId(input.employeeId)) throw invalidValueError("employeeId");
  const scope = scopeOf(viewer);
  const db = getDb();
  const [employee] = await db
    .select({ _id: employees._id, code: employees.code, name: employees.name, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees._id, input.employeeId))
    .limit(1);
  if (!employee) throw new NotFoundError("Employee");
  if (scope.locationIds !== null) {
    // A branch-bound viewer sees the people of their branches only (§4.2).
    const others = await db.select({ id: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, employee._id));
    if (![employee.homeLocationId, ...others.map((row) => row.id)].some((id) => canAccessLocation(scope, id))) throw new NotFoundError("Employee");
  }
  const { today, days } = await weekAt(employee.homeLocationId, undefined);
  const from = input.from ?? days[0]!;
  const to = input.to ?? addDays(days[0]!, 27);
  if (!isDay(from) || !isDay(to) || to < from) throw new ValidationError("Pick a period");
  if (daysBetween(from, to).length > 400) throw new ValidationError("Pick a period of at most 400 days");
  const rows = await shiftsWithTemplate(db)
    .where(
      and(
        eq(hrShifts.employeeId, employee._id),
        gte(hrShifts.day, from),
        lte(hrShifts.day, to),
        mayManage(viewer) ? undefined : ne(hrShifts.status, "draft"),
        scope.locationIds === null ? undefined : inArray(hrShifts.locationId, [...scope.locationIds]),
      ),
    )
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
  const branchIds = [...new Set(rows.map((row) => row.locationId))];
  const names = new Map(
    branchIds.length > 0
      ? (await db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, branchIds))).map((row) => [row._id, row.name])
      : [],
  );
  const zones = await branchTimeZones(branchIds);
  const fallback = await businessTimeZone();
  return {
    employee: { _id: employee._id, code: employee.code, name: employee.name },
    from,
    to,
    today,
    weekStart: days[0]!,
    shifts: rows.map((row) => ({ ...toRow(row), branchName: names.get(row.locationId) ?? "", timeZone: zones.get(row.locationId) ?? fallback })),
  };
}

// ---------------------------------------------------------------------------
// The check

/** Everything the check of roster-rules.ts reads about these shifts' people, branches and days. */
async function checkContext(executor: Executor, candidates: readonly CheckShift[]) {
  const employeeIds = [...new Set(candidates.map((shift) => shift.employeeId))];
  const days = candidates.map((shift) => shift.day).sort();
  // A night shift the day before can reach into the first day; one on the last day into the next.
  const from = addDays(days[0]!, -1);
  const to = addDays(days[days.length - 1]!, 1);
  const others: CheckShift[] = await executor
    .select({
      _id: hrShifts._id,
      employeeId: hrShifts.employeeId,
      locationId: hrShifts.locationId,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      status: hrShifts.status,
    })
    .from(hrShifts)
    .where(and(inArray(hrShifts.employeeId, employeeIds), gte(hrShifts.day, from), lte(hrShifts.day, to), ne(hrShifts.status, "cancelled")));
  const people = await executor
    .select({ _id: employees._id, name: employees.name, homeLocationId: employees.homeLocationId, hireDate: employees.hireDate, endDate: employees.endDate })
    .from(employees)
    .where(inArray(employees._id, employeeIds));
  const theirBranches = await executor
    .select({ employeeId: employeeLocations.employeeId, locationId: employeeLocations.locationId })
    .from(employeeLocations)
    .where(inArray(employeeLocations.employeeId, employeeIds));
  const employeeMap = new Map<string, CheckEmployee>(
    people.map((person) => [
      person._id,
      {
        name: person.name,
        homeLocationId: person.homeLocationId,
        locationIds: theirBranches.filter((row) => row.employeeId === person._id).map((row) => row.locationId),
        hireDate: person.hireDate,
        endDate: person.endDate,
      },
    ]),
  );
  const branchIds = [...new Set([...candidates, ...others].map((shift) => shift.locationId))];
  const branchNames = new Map(
    (await executor.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, branchIds))).map((row) => [
      row._id,
      row.name,
    ]),
  );
  return {
    others,
    employees: employeeMap,
    leave: await approvedLeave(executor, employeeIds, days[0]!, days[days.length - 1]!),
    holidays: await holidaysBetween(executor, days[0]!, days[days.length - 1]!, branchIds),
    branchNames,
    timeZones: await branchTimeZones(branchIds),
    defaultTimeZone: await businessTimeZone(),
    // HRM2 §4.16: a time they said they cannot work, a warning only (nothing while availability is off).
    unavailable: await approvedUnavailable(executor, employeeIds, days[0]!, days[days.length - 1]!),
  };
}

async function checkOf(executor: Executor, candidates: readonly LabourCandidate[]): Promise<RosterCheck> {
  if (candidates.length === 0) return { blocking: [], warnings: [] };
  const check = checkShifts({ candidates, ...(await checkContext(executor, candidates)) });
  // P35: the labour-law reminders, warnings only.
  return { ...check, warnings: [...check.warnings, ...(await rosterLabourIssues(executor, candidates))] };
}

/** The week's drafts at a branch, as the check reads them. */
async function weekDrafts(executor: Executor, locationId: string, days: readonly string[], forUpdate = false): Promise<CheckShift[]> {
  const query = executor
    .select({
      _id: hrShifts._id,
      employeeId: hrShifts.employeeId,
      locationId: hrShifts.locationId,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      status: hrShifts.status,
    })
    .from(hrShifts)
    .where(and(eq(hrShifts.locationId, locationId), gte(hrShifts.day, days[0]!), lte(hrShifts.day, days[6]!), eq(hrShifts.status, "draft")))
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
  return forUpdate ? query.for("update") : query;
}

/** What publishing the week would meet (§4.5): the overlaps that block it and the warnings. */
export async function checkWeek(viewer: RosterViewer, input: { locationId: string; day?: string }): Promise<RosterCheck & { drafts: number }> {
  await requireBranch(scopeOf(viewer), input.locationId);
  const { days } = await weekAt(input.locationId, input.day);
  const drafts = await weekDrafts(getDb(), input.locationId, days);
  return { ...(await checkOf(getDb(), drafts)), drafts: drafts.length };
}

// ---------------------------------------------------------------------------
// Writing

function assertShiftFields(input: Partial<ShiftInput>): void {
  const errors: Record<string, string[]> = {};
  if (input.day !== undefined && !isDay(input.day)) errors.day = ["Pick a day"];
  for (const key of ["startMinute", "endMinute"] as const) {
    const value = input[key];
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value >= MINUTES_PER_DAY)) errors[key] = ["Pick a time of day"];
  }
  if (input.breakMinutes !== undefined && (!Number.isInteger(input.breakMinutes) || input.breakMinutes < 0 || input.breakMinutes > MAX_BREAK_MINUTES)) {
    errors.breakMinutes = [`A break is 0 to ${MAX_BREAK_MINUTES} minutes`];
  }
  const breakStart = input.breakStartMinute;
  if (breakStart !== undefined && breakStart !== null && (!Number.isInteger(breakStart) || breakStart < 0 || breakStart >= MINUTES_PER_DAY)) errors.breakStartMinute = ["Pick a time of day"];
  if (input.label && input.label.length > SHIFT_LABEL_MAX) errors.label = [`Up to ${SHIFT_LABEL_MAX} characters`];
  if (input.note && input.note.length > SHIFT_NOTE_MAX) errors.note = [`Up to ${SHIFT_NOTE_MAX} characters`];
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
}

function assertTimes(times: { startMinute: number; endMinute: number; breakMinutes: number }): void {
  const problem = shiftTimesProblem(times);
  if (problem === "same_time") throw new ValidationError({ endMinute: ["The end must differ from the start"] });
  if (problem === "break_too_long") throw new ValidationError({ breakMinutes: ["The break is as long as the shift"] });
}

/** The break's start as an instant, refused when the break does not fit inside the shift. */
function placedBreak(input: { day: string; startMinute: number; endMinute: number; breakMinutes: number; breakStartMinute?: number | null }, timeZone: string): Date | null {
  const at = breakStartsAt(input, timeZone);
  if (at === "outside") throw new ValidationError({ breakStartMinute: ["The break must fit inside the shift"] });
  return at;
}

async function requireEmployee(executor: Executor, employeeId: string): Promise<{ _id: string; name: string }> {
  if (!isValidId(employeeId)) throw invalidValueError("employeeId");
  const [employee] = await executor.select({ _id: employees._id, name: employees.name }).from(employees).where(eq(employees._id, employeeId)).limit(1);
  if (!employee) throw new NotFoundError("Employee");
  return employee;
}

async function templateIdOrNull(executor: Executor, templateId: string | null | undefined): Promise<string | null> {
  if (!templateId || !isValidId(templateId)) return null;
  const [template] = await executor.select({ _id: hrShiftTemplates._id }).from(hrShiftTemplates).where(eq(hrShiftTemplates._id, templateId)).limit(1);
  return template?._id ?? null;
}

const text = (value: string | null | undefined) => (value ?? "").trim() || null;

/**
 * Puts a draft shift on the roster. Returns it with what the check finds for
 * it now: an overlap does not stop a draft, only the publish (§4.5).
 */
export async function createShift(viewer: RosterViewer, input: ShiftInput): Promise<{ shift: RosterShiftRow; issues: RosterCheck }> {
  assertShiftFields(input);
  assertTimes(input);
  await requireBranch(scopeOf(viewer), input.locationId);
  const db = getDb();
  await requireEmployee(db, input.employeeId);
  const timeZone = (await branchTimeZones([input.locationId])).get(input.locationId) ?? (await businessTimeZone());
  const { startsAt, endsAt } = shiftTimes(input.day, input.startMinute, input.endMinute, timeZone);
  const breakAt = placedBreak(input, timeZone);
  const [created] = await db
    .insert(hrShifts)
    .values({
      locationId: input.locationId,
      employeeId: input.employeeId,
      day: input.day,
      startsAt,
      endsAt,
      breakMinutes: input.breakMinutes,
      breakStartsAt: breakAt,
      templateId: await templateIdOrNull(db, input.templateId),
      label: text(input.label),
      note: text(input.note),
      status: "draft",
    })
    .returning({ _id: hrShifts._id });
  const shift = (await shiftById(db, created!._id))!;
  return { shift: toRow(shift), issues: await checkOf(db, [shift]) };
}

/**
 * Changes a shift (`version` must be the one read). A draft takes any change,
 * another person included. A published shift stays published and keeps its
 * person (cancel it and make a new one to hand it on); the change must not
 * put them in two places at once, and they hear of it (`notifyShiftChanged`).
 */
export async function updateShift(
  viewer: RosterViewer,
  shiftId: string,
  changes: ShiftChanges,
): Promise<{ before: RosterShiftRow; after: RosterShiftRow; issues: RosterCheck }> {
  assertShiftFields(changes);
  const scope = scopeOf(viewer);
  const result = await withTransaction("hr.roster.update-shift", async (tx) => {
    const current = await shiftById(tx, shiftId, true);
    if (!current) throw new NotFoundError("Shift");
    assertLocationAccess(scope, current.locationId);
    if (current.status === "cancelled") throw new ConflictError("This shift was cancelled");
    if (current.version !== changes.version) throw new ConflictError("Someone else changed this shift. Reload the roster and try again");
    const employeeId = changes.employeeId ?? current.employeeId;
    if (employeeId !== current.employeeId) {
      if (current.status === "published") {
        throw new ValidationError({ employeeId: ["A published shift keeps its person: cancel it and add a new one for someone else"] });
      }
      await requireEmployee(tx, employeeId);
    }
    const timeZone = (await branchTimeZones([current.locationId])).get(current.locationId) ?? (await businessTimeZone());
    const typed = shiftMinutes(current, timeZone);
    const times = {
      startMinute: changes.startMinute ?? typed.startMinute,
      endMinute: changes.endMinute ?? typed.endMinute,
      breakMinutes: changes.breakMinutes ?? current.breakMinutes,
    };
    assertTimes(times);
    const day = changes.day ?? current.day;
    const { startsAt, endsAt } = shiftTimes(day, times.startMinute, times.endMinute, timeZone);
    // A break not retyped keeps its time of day, so it moves with the shift.
    const breakStartMinute = changes.breakStartMinute !== undefined ? changes.breakStartMinute : current.breakStartsAt ? businessMinuteOfDay(current.breakStartsAt, timeZone) : null;
    const breakAt = placedBreak({ day, ...times, breakStartMinute }, timeZone);
    const next: LabourCandidate = { _id: current._id, employeeId, locationId: current.locationId, day, startsAt, endsAt, status: current.status, breakMinutes: times.breakMinutes };
    const issues = await checkOf(tx, [next]);
    if (current.status === "published" && issues.blocking.length > 0) {
      throw new ConflictError("This change puts someone in two places at once", { ...issues });
    }
    await tx
      .update(hrShifts)
      .set({
        employeeId,
        day,
        startsAt,
        endsAt,
        breakMinutes: times.breakMinutes,
        breakStartsAt: breakAt,
        templateId: changes.templateId === undefined ? current.templateId : await templateIdOrNull(tx, changes.templateId),
        label: changes.label === undefined ? current.label : text(changes.label),
        note: changes.note === undefined ? current.note : text(changes.note),
        version: sql`${hrShifts.version} + 1`,
      })
      .where(eq(hrShifts._id, current._id));
    const after = (await shiftById(tx, current._id))!;
    return { before: toRow(current), after: toRow(after), issues };
  });
  if (result.after.status === "published") await notifyShiftChanged({ shiftId: result.after._id, change: "changed" });
  return result;
}

/**
 * Takes a shift off the roster (`version` must be the one read): a draft is
 * deleted, nobody having seen it; a published shift becomes `cancelled`, so
 * the record stays, and its person hears.
 */
export async function cancelShift(
  viewer: RosterViewer,
  shiftId: string,
  version: number,
): Promise<{ shift: RosterShiftRow; outcome: "deleted" | "cancelled" }> {
  const scope = scopeOf(viewer);
  const result = await withTransaction("hr.roster.cancel-shift", async (tx) => {
    const current = await shiftById(tx, shiftId, true);
    if (!current) throw new NotFoundError("Shift");
    assertLocationAccess(scope, current.locationId);
    if (current.status === "cancelled") throw new ConflictError("This shift is already cancelled");
    if (current.version !== version) throw new ConflictError("Someone else changed this shift. Reload the roster and try again");
    if (current.status === "draft") {
      await tx.delete(hrShifts).where(eq(hrShifts._id, current._id));
      return { shift: toRow(current), outcome: "deleted" as const };
    }
    await tx
      .update(hrShifts)
      .set({ status: "cancelled", version: sql`${hrShifts.version} + 1` })
      .where(eq(hrShifts._id, current._id));
    return { shift: toRow({ ...current, status: "cancelled", version: current.version + 1 }), outcome: "cancelled" as const };
  });
  if (result.outcome === "cancelled") await notifyShiftChanged({ shiftId: result.shift._id, change: "cancelled" });
  return result;
}

export interface CopySkip {
  employeeId: string;
  name: string;
  day: string;
  reason: CopySkipReason;
}

/**
 * "Copy last week" (§4.5): every shift of the week before at the branch
 * (draft or published) as a draft seven days on, at the same times on the
 * wall clock. Leaves out whoever has left by that day, is on approved leave
 * then, or already has a shift starting at that moment, and lists them.
 */
export async function copyPreviousWeek(viewer: RosterViewer, input: { locationId: string; day?: string }): Promise<{ created: number; skipped: CopySkip[] }> {
  await requireBranch(scopeOf(viewer), input.locationId);
  const { timeZone, days } = await weekAt(input.locationId, input.day);
  const first = days[0]!;
  const last = days[6]!;
  return withTransaction("hr.roster.copy-week", async (tx) => {
    const source = await tx
      .select({
        employeeId: hrShifts.employeeId,
        day: hrShifts.day,
        startsAt: hrShifts.startsAt,
        endsAt: hrShifts.endsAt,
        breakMinutes: hrShifts.breakMinutes,
        templateId: hrShifts.templateId,
        label: hrShifts.label,
        note: hrShifts.note,
      })
      .from(hrShifts)
      .where(
        and(
          eq(hrShifts.locationId, input.locationId),
          gte(hrShifts.day, addDays(first, -7)),
          lte(hrShifts.day, addDays(last, -7)),
          ne(hrShifts.status, "cancelled"),
        ),
      )
      .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
    if (source.length === 0) return { created: 0, skipped: [] };
    const employeeIds = [...new Set(source.map((shift) => shift.employeeId))];
    const people = new Map(
      (
        await tx
          .select({ _id: employees._id, name: employees.name, status: employees.status, endDate: employees.endDate })
          .from(employees)
          .where(inArray(employees._id, employeeIds))
      ).map((person) => [person._id, person]),
    );
    const leave = await approvedLeave(tx, employeeIds, first, last);
    const taken = new Set(
      (
        await tx
          .select({ employeeId: hrShifts.employeeId, startsAt: hrShifts.startsAt })
          .from(hrShifts)
          .where(and(inArray(hrShifts.employeeId, employeeIds), gte(hrShifts.day, addDays(first, -1)), lte(hrShifts.day, last), ne(hrShifts.status, "cancelled")))
      ).map((shift) => `${shift.employeeId}:${shift.startsAt.getTime()}`),
    );

    const skipped: CopySkip[] = [];
    const rows: Array<typeof hrShifts.$inferInsert> = [];
    for (const shift of source) {
      const person = people.get(shift.employeeId);
      if (!person) continue;
      const day = addDays(shift.day, 7);
      const typed = shiftMinutes(shift, timeZone);
      const { startsAt, endsAt } = shiftTimes(day, typed.startMinute, typed.endMinute, timeZone);
      const key = `${shift.employeeId}:${startsAt.getTime()}`;
      const reason = copySkipReason({
        day,
        employee: person,
        onLeave: leave.some((entry) => entry.employeeId === shift.employeeId && entry.fromDay <= day && day <= entry.toDay),
        exists: taken.has(key),
      });
      if (reason) {
        skipped.push({ employeeId: person._id, name: person.name, day, reason });
        continue;
      }
      taken.add(key);
      rows.push({
        locationId: input.locationId,
        employeeId: shift.employeeId,
        day,
        startsAt,
        endsAt,
        breakMinutes: shift.breakMinutes,
        templateId: shift.templateId,
        label: shift.label,
        note: shift.note,
        status: "draft",
      });
    }
    if (rows.length > 0) await tx.insert(hrShifts).values(rows);
    return { created: rows.length, skipped };
  });
}

/**
 * "Publish" (§4.5): every draft of the week at the branch, at once, after the
 * check. An overlap refuses the whole publish with 409 and the issues in its
 * details; warnings never stop it and come back with the result. Then
 * everyone whose shifts were just published hears (`notifyRosterPublished`),
 * the notice numbered by how many publishes the week has had.
 */
export async function publishWeek(
  viewer: RosterViewer,
  input: { locationId: string; day?: string },
): Promise<{ published: number; weekStart: string; warnings: RosterCheck["warnings"]; employeeIds: string[]; version: number }> {
  await requireBranch(scopeOf(viewer), input.locationId);
  const { days } = await weekAt(input.locationId, input.day);
  const result = await withTransaction("hr.roster.publish-week", async (tx) => {
    const drafts = await weekDrafts(tx, input.locationId, days, true);
    if (drafts.length === 0) return { published: 0, weekStart: days[0]!, warnings: [], employeeIds: [], version: 0 };
    const issues = await checkOf(tx, drafts);
    if (issues.blocking.length > 0) throw new ConflictError("Some shifts overlap. Fix them before publishing", { ...issues });
    const now = new Date();
    await tx
      .update(hrShifts)
      .set({ status: "published", publishedAt: now, publishedByUserId: viewer.id, publishedByName: viewer.name, version: sql`${hrShifts.version} + 1` })
      .where(inArray(hrShifts._id, drafts.map((shift) => shift._id)));
    const [publishes] = await tx
      .select({ count: sql<number>`count(distinct ${hrShifts.publishedAt})::int` })
      .from(hrShifts)
      .where(and(eq(hrShifts.locationId, input.locationId), gte(hrShifts.day, days[0]!), lte(hrShifts.day, days[6]!)));
    return {
      published: drafts.length,
      weekStart: days[0]!,
      warnings: issues.warnings,
      employeeIds: [...new Set(drafts.map((shift) => shift.employeeId))],
      version: Number(publishes?.count ?? 1),
    };
  });
  if (result.published > 0) {
    await notifyRosterPublished({ locationId: input.locationId, weekStart: result.weekStart, employeeIds: result.employeeIds, version: result.version });
  }
  return result;
}

// ---------------------------------------------------------------------------
// HRM2: an open shift given (docs/HRM2_PLAN.md §4.16, Q24)

/** An open shift as it becomes someone's shift. */
export interface OpenShiftPlacement {
  locationId: string;
  employeeId: string;
  day: string;
  startsAt: Date;
  endsAt: Date;
  breakMinutes: number;
  templateId: string | null;
  label: string | null;
  note: string | null;
}

/** The check of a shift not yet made (an open shift about to be given): what `placeOpenShift` and the open shifts' eligibility read. */
export async function checkPlacement(executor: Executor, placement: OpenShiftPlacement): Promise<RosterCheck> {
  return checkOf(executor, [
    {
      _id: "000000000000000000000000",
      employeeId: placement.employeeId,
      locationId: placement.locationId,
      day: placement.day,
      startsAt: placement.startsAt,
      endsAt: placement.endsAt,
      status: "draft",
      breakMinutes: placement.breakMinutes,
    },
  ]);
}

/**
 * Gives an open shift to someone, inside the caller's transaction
 * (lib/hr/open-shifts.ts): an ordinary published shift, made here so the
 * roster stays the one writer of `hr_shifts` and everything that reads a
 * published shift (attendance, absence, labour law, My work) holds. The
 * check runs first: an overlap refuses it (409 with the issues); the
 * warnings come back. The person hears through the open shift's own notice.
 */
export async function placeOpenShift(
  tx: Executor,
  placement: OpenShiftPlacement,
  by: { id: string | null; name: string },
): Promise<{ shiftId: string; warnings: RosterCheck["warnings"] }> {
  await requireEmployee(tx, placement.employeeId);
  const issues = await checkPlacement(tx, placement);
  if (issues.blocking.length > 0) throw new ConflictError("This puts someone in two places at once", { ...issues });
  const [created] = await tx
    .insert(hrShifts)
    .values({
      locationId: placement.locationId,
      employeeId: placement.employeeId,
      day: placement.day,
      startsAt: placement.startsAt,
      endsAt: placement.endsAt,
      breakMinutes: placement.breakMinutes,
      templateId: await templateIdOrNull(tx, placement.templateId),
      label: text(placement.label),
      note: text(placement.note),
      status: "published",
      publishedAt: new Date(),
      publishedByUserId: by.id,
      publishedByName: by.name,
    })
    .returning({ _id: hrShifts._id });
  return { shiftId: created!._id, warnings: issues.warnings };
}
