import "server-only";

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { assertLocationAccess, canAccessLocation, scopeOf } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { addDays } from "@/lib/dates/business-time";
import { availabilityProblem, windowCurrent, type AvailabilityWindow } from "@/lib/hr/availability-rules";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { hrDay, weekDays } from "@/lib/hr/hr-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import type { AvailabilityKind, AvailabilityStatus } from "@/lib/hr/hr-values";
import { notifyAvailabilityDecided } from "@/lib/hr/roster-extra-notices";
import type { AvailabilityInput } from "@/lib/hr/roster-extra-schemas";
import type { CheckUnavailable } from "@/lib/hr/roster-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeAvailability, employeeLocations, employees } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Availability (docs/HRM2_PLAN.md §4.16): when someone cannot work, or would
 * rather. The one writer of `employee_availability`.
 *
 * - **From My work** a person enters their own (found by their session, never
 *   an id sent). With Settings → HR "needs approval" on it waits (`pending`)
 *   until a manager of their branch decides, otherwise it counts at once.
 * - **From the roster** a manager (`hr.manage_roster`, at their branches)
 *   enters it for someone without a login, approved as they enter it, and
 *   approves or refuses what is waiting. Nobody decides their own.
 * - **What it does:** an approved "cannot work" window is a yellow warning on
 *   the roster and in the publish check (roster-rules.ts), and keeps an open
 *   shift from being offered to them; it never refuses a shift.
 *
 * The activity log says who entered or decided what, never the times.
 */

/** Who acts from My work: the session. */
export interface AvailabilitySelf {
  userId: string;
  name: string;
  audit: AuditContext;
}

/** A manager on the roster. */
export interface AvailabilityManager {
  id: string;
  name: string;
  isOwner: boolean;
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
  audit: AuditContext;
}

export interface AvailabilityView {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  weekday: number | null;
  day: string | null;
  fromMinute: number | null;
  toMinute: number | null;
  kind: AvailabilityKind;
  fromDay: string | null;
  toDay: string | null;
  status: AvailabilityStatus;
  note: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
}

const VIEW = {
  id: employeeAvailability._id,
  employeeId: employeeAvailability.employeeId,
  employeeName: employees.name,
  employeeCode: employees.code,
  weekday: employeeAvailability.weekday,
  day: employeeAvailability.day,
  fromMinute: employeeAvailability.fromMinute,
  toMinute: employeeAvailability.toMinute,
  kind: employeeAvailability.kind,
  fromDay: employeeAvailability.fromDay,
  toDay: employeeAvailability.toDay,
  status: employeeAvailability.status,
  note: employeeAvailability.note,
  decidedByName: employeeAvailability.decidedByName,
  decidedAt: employeeAvailability.decidedAt,
  createdAt: employeeAvailability.createdAt,
};

type ViewRow = Omit<AvailabilityView, "decidedAt" | "createdAt"> & { decidedAt: Date | null; createdAt: Date };

const toView = (row: ViewRow): AvailabilityView => ({ ...row, decidedAt: row.decidedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() });

function views(where: SQL | undefined): Promise<ViewRow[]> {
  return getDb()
    .select(VIEW)
    .from(employeeAvailability)
    .innerJoin(employees, eq(employees._id, employeeAvailability.employeeId))
    .where(where)
    .orderBy(asc(employees.name), sql`${employeeAvailability.day} nulls first`, asc(employeeAvailability.weekday), asc(employeeAvailability.fromMinute), desc(employeeAvailability.createdAt)) as Promise<ViewRow[]>;
}

/** Windows in force somewhere from `from` to `to`: one day inside, or a weekday whose from–until reaches it. */
function inForce(from: string, to: string): SQL {
  return or(
    and(isNotNull(employeeAvailability.day), gte(employeeAvailability.day, from), lte(employeeAvailability.day, to)),
    and(
      isNotNull(employeeAvailability.weekday),
      or(isNull(employeeAvailability.fromDay), lte(employeeAvailability.fromDay, to)),
      or(isNull(employeeAvailability.toDay), gte(employeeAvailability.toDay, from)),
    ),
  )!;
}

/**
 * The approved "cannot work" windows of these people in force from `from` to
 * `to` (a day either side, for night shifts): what the roster's check and the
 * open shifts read. Nothing while availability is switched off.
 */
export async function approvedUnavailable(
  executor: Executor,
  employeeIds: readonly string[],
  from: string,
  to: string,
  hr?: unknown,
): Promise<CheckUnavailable[]> {
  const ids = [...new Set(employeeIds.filter(isValidId))];
  if (ids.length === 0) return [];
  if (!hrFeatureOn(hr ?? (await getSettingsLean()).hr, "availability")) return [];
  return executor
    .select({
      employeeId: employeeAvailability.employeeId,
      weekday: employeeAvailability.weekday,
      day: employeeAvailability.day,
      fromMinute: employeeAvailability.fromMinute,
      toMinute: employeeAvailability.toMinute,
      fromDay: employeeAvailability.fromDay,
      toDay: employeeAvailability.toDay,
    })
    .from(employeeAvailability)
    .where(
      and(
        inArray(employeeAvailability.employeeId, ids),
        eq(employeeAvailability.kind, "unavailable"),
        eq(employeeAvailability.status, "approved"),
        inForce(addDays(from, -1), addDays(to, 1)),
      ),
    );
}

/** A window typed in, checked; 422 naming the field that is wrong. */
function windowOf(input: AvailabilityInput): AvailabilityWindow & { kind: AvailabilityKind; note: string | null } {
  const window = {
    weekday: input.weekday ?? null,
    day: input.day ?? null,
    fromMinute: input.fromMinute ?? null,
    toMinute: input.toMinute ?? null,
    fromDay: input.day ? null : (input.fromDay ?? null),
    toDay: input.day ? null : (input.toDay ?? null),
  };
  const problem = availabilityProblem(window);
  if (problem === "when") throw new ValidationError({ weekday: ["Choose a day of the week or a date"] });
  if (problem === "weekday") throw new ValidationError({ weekday: ["Choose a day of the week"] });
  if (problem === "minutes") throw new ValidationError({ fromMinute: ["Give both times, or neither for the whole day"] });
  if (problem === "same_time") throw new ValidationError({ toMinute: ["The end must differ from the start"] });
  if (problem === "days") throw new ValidationError({ toDay: ["The last day must not be before the first"] });
  return { ...window, kind: input.kind, note: input.note?.trim() || null };
}

async function auditEntry(context: AuditContext, action: "CREATE" | "DELETE" | "STATUS_CHANGE", entryId: string, employee: { code: string; name: string }, summary: string, after: Record<string, unknown> = {}) {
  await audit(context, { action, resource: "availability", resourceId: entryId, resourceName: `${employee.code} ${employee.name}`, changes: { after, summary } });
}

// ---------------------------------------------------------------------------
// My work

async function myFile(userId: string) {
  const [row] = await getDb()
    .select({ _id: employees._id, code: employees.code, name: employees.name, status: employees.status, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  if (!row) throw new NotFoundError("HR file");
  return row;
}

export interface MyAvailability {
  today: string;
  needsApproval: boolean;
  entries: AvailabilityView[];
}

/** My work → Availability: their own windows still in force or still to come, and those waiting or refused lately. */
export async function myAvailability(userId: string, now = new Date()): Promise<MyAvailability> {
  const self = await myFile(userId);
  const today = hrDay(now, await branchTimeZone(self.homeLocationId));
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const rows = await views(eq(employeeAvailability.employeeId, self._id));
  return { today, needsApproval: hr.availability.needsApproval, entries: rows.filter((row) => windowCurrent(row, today)).map(toView) };
}

/** Enters one of their own: waiting for a manager while approval is needed, else in force at once. */
export async function addMyAvailability(actor: AvailabilitySelf, input: AvailabilityInput): Promise<AvailabilityView> {
  const self = await myFile(actor.userId);
  if (self.status !== "active") throw new ApiError("Only someone still employed can enter availability", 409, "EMPLOYMENT_ENDED");
  const window = windowOf(input);
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const status: AvailabilityStatus = hr.availability.needsApproval ? "pending" : "approved";
  const [row] = await getDb()
    .insert(employeeAvailability)
    .values({ employeeId: self._id, ...window, status })
    .returning({ _id: employeeAvailability._id });
  await auditEntry(actor.audit, "CREATE", row!._id, self, `${self.name} entered their availability`, { status, kind: window.kind });
  return toView((await views(eq(employeeAvailability._id, row!._id)))[0]!);
}

/** Takes one of their own off. */
export async function removeMyAvailability(actor: AvailabilitySelf, entryId: string): Promise<void> {
  const self = await myFile(actor.userId);
  if (!isValidId(entryId)) throw new NotFoundError("Availability");
  const [row] = await getDb()
    .delete(employeeAvailability)
    .where(and(eq(employeeAvailability._id, entryId), eq(employeeAvailability.employeeId, self._id)))
    .returning({ _id: employeeAvailability._id });
  if (!row) throw new NotFoundError("Availability");
  await auditEntry(actor.audit, "DELETE", entryId, self, `${self.name} removed an availability entry`);
}

// ---------------------------------------------------------------------------
// The roster (managers)

const mayManage = (viewer: Pick<AvailabilityManager, "permissions">) => hasPermission(viewer.permissions, "hr.manage_roster");

/** People who work at a branch: home there, or one of their other branches. */
function worksAt(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    sql`exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${employeeLocations.locationId} = ${locationId})`,
  )!;
}

export interface BranchAvailability {
  weekStart: string;
  days: string[];
  canManage: boolean;
  needsApproval: boolean;
  /** Windows in force this week, approved. */
  entries: AvailabilityView[];
  /** Waiting for a decision (any week); for a manager only. */
  pending: AvailabilityView[];
  /** Whom a manager may enter it for: the branch's people still employed. */
  people: Array<{ _id: string; code: string; name: string; hasLogin: boolean }>;
}

/** The roster's layer: the branch's availability in force this week, and what waits for a decision. */
export async function branchAvailability(viewer: AvailabilityManager, input: { locationId: string; week?: string }): Promise<BranchAvailability> {
  if (!isValidId(input.locationId)) throw new ValidationError({ locationId: ["Choose a branch"] });
  assertLocationAccess(scopeOf(viewer), input.locationId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(new Date(), await branchTimeZone(input.locationId, settings));
  const days = weekDays(input.week ?? today, hr.weekStartsOn);
  const canManage = mayManage(viewer);
  const atBranch = sql`${employeeAvailability.employeeId} in (select ${employees._id} from ${employees} where ${worksAt(input.locationId)})`;
  const entries = await views(and(atBranch, eq(employeeAvailability.status, "approved"), inForce(days[0]!, days[6]!)));
  const pending = canManage ? await views(and(atBranch, eq(employeeAvailability.status, "pending"))) : [];
  const people = canManage
    ? await getDb()
        .select({ _id: employees._id, code: employees.code, name: employees.name, hasLogin: sql<boolean>`${employees.userId} is not null` })
        .from(employees)
        .where(and(worksAt(input.locationId), eq(employees.status, "active")))
        .orderBy(asc(employees.name), asc(employees.code))
    : [];
  return { weekStart: days[0]!, days, canManage, needsApproval: hr.availability.needsApproval, entries: entries.map(toView), pending: pending.map(toView), people };
}

/** The employee, when they work at one of the viewer's branches. */
async function managedEmployee(viewer: AvailabilityManager, employeeId: string) {
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const [row] = await getDb()
    .select({ _id: employees._id, code: employees.code, name: employees.name, status: employees.status, homeLocationId: employees.homeLocationId, userId: employees.userId })
    .from(employees)
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!row) throw new NotFoundError("Employee");
  const scope = scopeOf(viewer);
  if (scope.locationIds !== null) {
    const others = await getDb().select({ id: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, row._id));
    if (![row.homeLocationId, ...others.map((other) => other.id)].some((id) => canAccessLocation(scope, id))) throw new NotFoundError("Employee");
  }
  return row;
}

/** A manager enters it for someone (usually without a login): in force at once. */
export async function addAvailabilityFor(viewer: AvailabilityManager, employeeId: string, input: AvailabilityInput): Promise<AvailabilityView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const employee = await managedEmployee(viewer, employeeId);
  const window = windowOf(input);
  const now = new Date();
  const [row] = await getDb()
    .insert(employeeAvailability)
    .values({ employeeId: employee._id, ...window, status: "approved", decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: now })
    .returning({ _id: employeeAvailability._id });
  await auditEntry(viewer.audit, "CREATE", row!._id, employee, `Entered ${employee.name}'s availability`, { status: "approved", kind: window.kind });
  return toView((await views(eq(employeeAvailability._id, row!._id)))[0]!);
}

async function managedEntry(viewer: AvailabilityManager, entryId: string) {
  if (!isValidId(entryId)) throw new NotFoundError("Availability");
  const [row] = await getDb().select().from(employeeAvailability).where(eq(employeeAvailability._id, entryId)).limit(1);
  if (!row) throw new NotFoundError("Availability");
  return { row, employee: await managedEmployee(viewer, row.employeeId) };
}

/** A manager takes one off. */
export async function removeAvailability(viewer: AvailabilityManager, entryId: string): Promise<void> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const { employee } = await managedEntry(viewer, entryId);
  await getDb().delete(employeeAvailability).where(eq(employeeAvailability._id, entryId));
  await auditEntry(viewer.audit, "DELETE", entryId, employee, `Removed an availability entry of ${employee.name}`);
}

/** Approves or refuses a window that waits; never one's own. */
export async function decideAvailability(viewer: AvailabilityManager, entryId: string, decision: "approved" | "rejected"): Promise<AvailabilityView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const { row, employee } = await managedEntry(viewer, entryId);
  if (employee.userId && employee.userId === viewer.id) throw new ApiError("You cannot decide your own availability", 403, "OWN_AVAILABILITY");
  const now = new Date();
  const [updated] = await getDb()
    .update(employeeAvailability)
    .set({ status: decision, decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: now, updatedAt: now })
    .where(and(eq(employeeAvailability._id, row._id), eq(employeeAvailability.status, "pending")))
    .returning({ _id: employeeAvailability._id });
  if (!updated) throw new ApiError("This was decided already", 409, "AVAILABILITY_DECIDED");
  await auditEntry(viewer.audit, "STATUS_CHANGE", row._id, employee, `${decision === "approved" ? "Approved" : "Refused"} ${employee.name}'s availability`, { status: decision });
  await notifyAvailabilityDecided({ entryId: row._id });
  return toView((await views(eq(employeeAvailability._id, row._id)))[0]!);
}
