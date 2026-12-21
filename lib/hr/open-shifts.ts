import "server-only";

import { and, asc, desc, eq, gt, gte, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { assertLocationAccess, scopeOf } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError, invalidValueError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { addDays } from "@/lib/dates/business-time";
import { hrDay, weekDays } from "@/lib/hr/hr-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import type { OpenShiftClaimStatus, OpenShiftStatus } from "@/lib/hr/hr-values";
import {
  managerMayAssign,
  myOpenShiftActions,
  openShiftIneligible,
  placesLeft,
  statusAfterAssign,
  type OpenShiftIneligible,
} from "@/lib/hr/open-shifts-rules";
import { checkPlacement, placeOpenShift, type OpenShiftPlacement } from "@/lib/hr/roster";
import { notifyOpenShiftAssigned, notifyOpenShiftPosted } from "@/lib/hr/roster-extra-notices";
import type { OpenShiftInput } from "@/lib/hr/roster-extra-schemas";
import { ROSTER_ISSUE_KINDS, shiftTimes, shiftTimesProblem, type RosterCheck } from "@/lib/hr/roster-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrOpenShiftClaims, hrOpenShifts, hrShiftTemplates, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Open shifts (docs/HRM2_PLAN.md §4.16, Q24): a shift with nobody on it yet,
 * posted for the people of its branch to ask for.
 *
 * - **Made and posted** on the roster (`hr.manage_roster`): times, break,
 *   label, how many people. Posting tells everyone who may take it.
 * - **Who may take it** is what the roster's own check says of that shift
 *   for them (lib/hr/roster.ts `checkPlacement`): employed that day, at their
 *   branch, not on leave, not on another shift then, not having said they
 *   cannot work then, no labour-law limit crossed (open-shifts-rules.ts).
 * - **Asking** from My work ("I'll take it"). With Settings → HR "who gets
 *   it" on *first*, the first one who may is given it at once; on *manager*
 *   the manager picks among those who asked.
 * - **Given:** the roster makes an ordinary published shift (`placeOpenShift`,
 *   the one writer of `hr_shifts`), so `hr_shifts.employee_id` stays required
 *   and attendance, absence and the labour rules read it as any other. Every
 *   place given: `filled`, and whoever still waited hears it went elsewhere.
 *
 * A branch-bound manager works only at their branches. The activity log says
 * who did what, never more.
 */

/** Who acts on the roster. */
export interface OpenShiftManager {
  id: string;
  name: string;
  isOwner: boolean;
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
  audit: AuditContext;
}

/** Who acts from My work: the session. */
export interface OpenShiftSelf {
  userId: string;
  name: string;
  audit: AuditContext;
}

export interface OpenShiftClaimView {
  id: string;
  employeeId: string;
  code: string;
  name: string;
  status: OpenShiftClaimStatus;
  shiftId: string | null;
  createdAt: string;
  decidedByName: string | null;
  /** For a claim still asked: what stands in the way now (null: nothing). */
  ineligible: OpenShiftIneligible | null;
}

export interface OpenShiftView {
  id: string;
  locationId: string;
  branchName: string;
  timeZone: string;
  day: string;
  startsAt: string;
  endsAt: string;
  breakMinutes: number;
  templateId: string | null;
  label: string | null;
  note: string | null;
  needed: number;
  assigned: number;
  status: OpenShiftStatus;
  postedAt: string | null;
  createdByName: string | null;
  version: number;
  /** For a manager only. */
  claims: OpenShiftClaimView[];
}

type OpenRow = typeof hrOpenShifts.$inferSelect;

const mayManage = (viewer: Pick<OpenShiftManager, "permissions">) => hasPermission(viewer.permissions, "hr.manage_roster");

/** 409 OPEN_SHIFT_NOT_ELIGIBLE, naming the reason for the screen to word (`hr.openShifts.reasons.<reason>`). */
function notEligible(message: string, reason: OpenShiftIneligible | null): ApiError {
  const error = new ApiError(message, 409, "OPEN_SHIFT_NOT_ELIGIBLE");
  error.details = { reason };
  return error;
}

async function auditOpen(context: AuditContext, action: "CREATE" | "STATUS_CHANGE", open: Pick<OpenRow, "_id" | "day">, branch: string, summary: string, after: Record<string, unknown>) {
  await audit(context, { action, resource: "openShift", resourceId: open._id, resourceName: `${branch} ${open.day}`, changes: { after, summary } });
}

async function branchName(executor: Executor, locationId: string): Promise<string> {
  const [row] = await executor.select({ name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  return row?.name ?? "";
}

async function lockedOpen(tx: Tx, id: string): Promise<OpenRow> {
  if (!isValidId(id)) throw new NotFoundError("Open shift");
  const [row] = await tx.select().from(hrOpenShifts).where(eq(hrOpenShifts._id, id)).for("update");
  if (!row) throw new NotFoundError("Open shift");
  return row;
}

const placementOf = (open: OpenRow, employeeId: string): OpenShiftPlacement => ({
  locationId: open.locationId,
  employeeId,
  day: open.day,
  startsAt: open.startsAt,
  endsAt: open.endsAt,
  breakMinutes: open.breakMinutes,
  templateId: open.templateId,
  label: open.label,
  note: open.note,
});

// ---------------------------------------------------------------------------
// Who may take it

/** People who work at a branch: home there, or one of their other branches. */
function worksAt(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    sql`exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${employeeLocations.locationId} = ${locationId})`,
  )!;
}

const LABOUR_FREE = new Set<string>(ROSTER_ISSUE_KINDS);

/**
 * Why each of these people may not take the open shift, or null: the
 * roster's own check of that shift for each of them (`checkPlacement`),
 * read by open-shifts-rules.ts.
 */
export async function eligibilityOf(executor: Executor, open: OpenRow, employeeIds: readonly string[], now = new Date()): Promise<Map<string, OpenShiftIneligible | null>> {
  const ids = [...new Set(employeeIds.filter(isValidId))];
  const answer = new Map<string, OpenShiftIneligible | null>();
  if (ids.length === 0) return answer;
  const people = await executor
    .select({ _id: employees._id, status: employees.status, hireDate: employees.hireDate, endDate: employees.endDate })
    .from(employees)
    .where(inArray(employees._id, ids));
  for (const person of people) {
    const check: RosterCheck = await checkPlacement(executor, placementOf(open, person._id));
    const has = (kind: string) => check.warnings.some((issue) => issue.kind === kind);
    answer.set(
      person._id,
      openShiftIneligible({
        day: open.day,
        person: { status: person.status, hireDate: person.hireDate, endDate: person.endDate, worksAtBranch: !has("not_their_branch") },
        onLeave: has("on_leave"),
        overlaps: check.blocking.length > 0,
        unavailable: has("unavailable"),
        labourWarnings: check.warnings.filter((issue) => !LABOUR_FREE.has(issue.kind)).length,
        started: open.startsAt.getTime() <= now.getTime(),
      }),
    );
  }
  return answer;
}

/** The people of the open shift's branch still employed: those it could be offered to. */
async function branchPeople(executor: Executor, open: OpenRow): Promise<string[]> {
  const rows = await executor
    .select({ _id: employees._id })
    .from(employees)
    .where(and(worksAt(open.locationId), eq(employees.status, "active"), lte(employees.hireDate, open.day)));
  return rows.map((row) => row._id);
}

// ---------------------------------------------------------------------------
// Reading

async function claimsOf(executor: Executor, openShiftIds: readonly string[]) {
  if (openShiftIds.length === 0) return [];
  return executor
    .select({
      id: hrOpenShiftClaims._id,
      openShiftId: hrOpenShiftClaims.openShiftId,
      employeeId: hrOpenShiftClaims.employeeId,
      code: employees.code,
      name: employees.name,
      status: hrOpenShiftClaims.status,
      shiftId: hrOpenShiftClaims.shiftId,
      createdAt: hrOpenShiftClaims.createdAt,
      decidedByName: hrOpenShiftClaims.decidedByName,
    })
    .from(hrOpenShiftClaims)
    .innerJoin(employees, eq(employees._id, hrOpenShiftClaims.employeeId))
    .where(inArray(hrOpenShiftClaims.openShiftId, [...openShiftIds]))
    .orderBy(asc(hrOpenShiftClaims.createdAt), asc(hrOpenShiftClaims._id));
}

async function viewsOf(executor: Executor, rows: readonly OpenRow[], withClaims: boolean): Promise<OpenShiftView[]> {
  const claims = await claimsOf(executor, rows.map((row) => row._id));
  const names = new Map<string, string>();
  const zones = new Map<string, string>();
  for (const locationId of new Set(rows.map((row) => row.locationId))) {
    names.set(locationId, await branchName(executor, locationId));
    zones.set(locationId, await branchTimeZone(locationId));
  }
  const views: OpenShiftView[] = [];
  for (const row of rows) {
    const own = claims.filter((claim) => claim.openShiftId === row._id);
    const asked = own.filter((claim) => claim.status === "asked");
    const reasons = withClaims && asked.length > 0 && row.status === "posted" ? await eligibilityOf(executor, row, asked.map((claim) => claim.employeeId)) : new Map();
    views.push({
      id: row._id,
      locationId: row.locationId,
      branchName: names.get(row.locationId) ?? "",
      timeZone: zones.get(row.locationId) ?? "UTC",
      day: row.day,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      breakMinutes: row.breakMinutes,
      templateId: row.templateId,
      label: row.label,
      note: row.note,
      needed: row.needed,
      assigned: own.filter((claim) => claim.status === "assigned").length,
      status: row.status,
      postedAt: row.postedAt?.toISOString() ?? null,
      createdByName: row.createdByName,
      version: row.version,
      claims: withClaims
        ? own.map((claim) => ({
            id: claim.id,
            employeeId: claim.employeeId,
            code: claim.code,
            name: claim.name,
            status: claim.status,
            shiftId: claim.shiftId,
            createdAt: claim.createdAt.toISOString(),
            decidedByName: claim.decidedByName,
            ineligible: claim.status === "asked" ? (reasons.get(claim.employeeId) ?? null) : null,
          }))
        : [],
    });
  }
  return views;
}

export interface BranchOpenShifts {
  weekStart: string;
  days: string[];
  canManage: boolean;
  assign: "manager" | "first";
  openShifts: OpenShiftView[];
}

/** The roster's open shifts row: the week's open shifts at a branch; drafts and claims for a manager only. */
export async function branchOpenShifts(viewer: OpenShiftManager, input: { locationId: string; week?: string }): Promise<BranchOpenShifts> {
  if (!isValidId(input.locationId)) throw invalidValueError("locationId");
  assertLocationAccess(scopeOf(viewer), input.locationId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(new Date(), await branchTimeZone(input.locationId, settings));
  const days = weekDays(input.week ?? today, hr.weekStartsOn);
  const canManage = mayManage(viewer);
  const rows = await getDb()
    .select()
    .from(hrOpenShifts)
    .where(
      and(
        eq(hrOpenShifts.locationId, input.locationId),
        gte(hrOpenShifts.day, days[0]!),
        lte(hrOpenShifts.day, days[6]!),
        canManage ? ne(hrOpenShifts.status, "cancelled") : inArray(hrOpenShifts.status, ["posted", "filled"]),
      ),
    )
    .orderBy(asc(hrOpenShifts.startsAt), asc(hrOpenShifts._id));
  return { weekStart: days[0]!, days, canManage, assign: hr.openShifts.assign, openShifts: await viewsOf(getDb(), rows, canManage) };
}

// ---------------------------------------------------------------------------
// The roster's side

/** A new open shift (a draft, or posted at once with `post`). */
export async function createOpenShift(viewer: OpenShiftManager, input: OpenShiftInput): Promise<OpenShiftView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  assertLocationAccess(scopeOf(viewer), input.locationId);
  const problem = shiftTimesProblem(input);
  if (problem === "same_time") throw new ValidationError({ endMinute: ["The end must differ from the start"] });
  if (problem === "break_too_long") throw new ValidationError({ breakMinutes: ["The break is as long as the shift"] });
  const db = getDb();
  const name = await branchName(db, input.locationId);
  if (!name) throw new NotFoundError("Branch");
  const timeZone = await branchTimeZone(input.locationId);
  const { startsAt, endsAt } = shiftTimes(input.day, input.startMinute, input.endMinute, timeZone);
  if (startsAt.getTime() <= Date.now()) throw new ValidationError({ day: ["An open shift must be still to come"] });
  let templateId: string | null = null;
  if (input.templateId) {
    const [template] = await db.select({ _id: hrShiftTemplates._id }).from(hrShiftTemplates).where(eq(hrShiftTemplates._id, input.templateId)).limit(1);
    templateId = template?._id ?? null;
  }
  const [row] = await db
    .insert(hrOpenShifts)
    .values({
      locationId: input.locationId,
      day: input.day,
      startsAt,
      endsAt,
      breakMinutes: input.breakMinutes,
      templateId,
      label: input.label?.trim() || null,
      note: input.note?.trim() || null,
      needed: input.needed,
      status: "draft",
      createdByUserId: viewer.id,
      createdByName: viewer.name,
    })
    .returning();
  await auditOpen(viewer.audit, "CREATE", row!, name, `Made an open shift at ${name} on ${row!.day}`, { status: "draft", needed: row!.needed });
  if (input.post) return postOpenShift(viewer, row!._id, row!.version);
  return (await viewsOf(db, [row!], true))[0]!;
}

/** Posts a draft: everyone who may take it hears. */
export async function postOpenShift(viewer: OpenShiftManager, openShiftId: string, version: number): Promise<OpenShiftView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  const { row, told } = await withTransaction("hr.open-shift.post", async (tx) => {
    const open = await lockedOpen(tx, openShiftId);
    assertLocationAccess(scope, open.locationId);
    if (open.version !== version) throw new ConflictError("Someone else changed this open shift. Reload the roster and try again");
    if (open.status !== "draft") throw new ApiError("This open shift is posted already", 409, "OPEN_SHIFT_POSTED");
    if (open.startsAt.getTime() <= Date.now()) throw new ApiError("This shift has started already", 409, "OPEN_SHIFT_STARTED");
    const [posted] = await tx
      .update(hrOpenShifts)
      .set({ status: "posted", postedAt: new Date(), version: sql`${hrOpenShifts.version} + 1` })
      .where(eq(hrOpenShifts._id, open._id))
      .returning();
    const reasons = await eligibilityOf(tx, posted!, await branchPeople(tx, posted!));
    return { row: posted!, told: [...reasons.entries()].filter(([, reason]) => reason === null).map(([employeeId]) => employeeId) };
  });
  const name = await branchName(getDb(), row.locationId);
  await auditOpen(viewer.audit, "STATUS_CHANGE", row, name, `Posted an open shift at ${name} on ${row.day}`, { status: "posted" });
  await notifyOpenShiftPosted({ openShiftId: row._id, employeeIds: told });
  return (await viewsOf(getDb(), [row], true))[0]!;
}

/**
 * Cancels a draft or a posted open shift: whoever still waited hears it is
 * gone. Shifts already given stay on the roster as any other shift.
 */
export async function cancelOpenShift(viewer: OpenShiftManager, openShiftId: string, version: number): Promise<OpenShiftView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  const { row, waited } = await withTransaction("hr.open-shift.cancel", async (tx) => {
    const open = await lockedOpen(tx, openShiftId);
    assertLocationAccess(scope, open.locationId);
    if (open.version !== version) throw new ConflictError("Someone else changed this open shift. Reload the roster and try again");
    if (open.status === "cancelled") throw new ApiError("This open shift is cancelled already", 409, "OPEN_SHIFT_CLOSED");
    if (open.status === "filled") throw new ApiError("Every place is given: change the shifts on the roster instead", 409, "OPEN_SHIFT_FILLED");
    const now = new Date();
    const declined = await tx
      .update(hrOpenShiftClaims)
      .set({ status: "declined", decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: now })
      .where(and(eq(hrOpenShiftClaims.openShiftId, open._id), eq(hrOpenShiftClaims.status, "asked")))
      .returning({ employeeId: hrOpenShiftClaims.employeeId });
    const [cancelled] = await tx
      .update(hrOpenShifts)
      .set({ status: "cancelled", version: sql`${hrOpenShifts.version} + 1` })
      .where(eq(hrOpenShifts._id, open._id))
      .returning();
    return { row: cancelled!, waited: declined.map((claim) => claim.employeeId) };
  });
  const name = await branchName(getDb(), row.locationId);
  await auditOpen(viewer.audit, "STATUS_CHANGE", row, name, `Cancelled an open shift at ${name} on ${row.day}`, { status: "cancelled" });
  if (waited.length > 0) await notifyOpenShiftAssigned({ openShiftId: row._id, assigned: [], passedOver: waited });
  return (await viewsOf(getDb(), [row], true))[0]!;
}

/**
 * Gives a place to one claim, inside the transaction: the roster's published
 * shift, the claim `assigned`, the open shift `filled` when it was the last
 * place (and the claims still waiting declined). Answers who still waited.
 */
async function give(tx: Tx, open: OpenRow, claim: { _id: string; employeeId: string }, by: { id: string | null; name: string }): Promise<{ passedOver: string[]; filled: boolean }> {
  const all = await tx.select({ _id: hrOpenShiftClaims._id, status: hrOpenShiftClaims.status }).from(hrOpenShiftClaims).where(eq(hrOpenShiftClaims.openShiftId, open._id));
  if (placesLeft(open.needed, all) <= 0) throw new ApiError("Every place of this shift is given", 409, "OPEN_SHIFT_FULL");
  const { shiftId } = await placeOpenShift(tx, placementOf(open, claim.employeeId), by);
  const now = new Date();
  await tx
    .update(hrOpenShiftClaims)
    .set({ status: "assigned", shiftId, decidedByUserId: by.id, decidedByName: by.name, decidedAt: now })
    .where(eq(hrOpenShiftClaims._id, claim._id));
  const assigned = all.filter((entry) => entry.status === "assigned").length + 1;
  const status = statusAfterAssign(open.status, assigned, open.needed);
  await tx.update(hrOpenShifts).set({ status, version: sql`${hrOpenShifts.version} + 1` }).where(eq(hrOpenShifts._id, open._id));
  if (status !== "filled") return { passedOver: [], filled: false };
  const declined = await tx
    .update(hrOpenShiftClaims)
    .set({ status: "declined", decidedByUserId: by.id, decidedByName: by.name, decidedAt: now })
    .where(and(eq(hrOpenShiftClaims.openShiftId, open._id), eq(hrOpenShiftClaims.status, "asked")))
    .returning({ employeeId: hrOpenShiftClaims.employeeId });
  return { passedOver: declined.map((row) => row.employeeId), filled: true };
}

/** A claim and its open shift, locked open shift first (as a claim from My work does), so two hands never deadlock. */
async function lockedClaim(tx: Tx, claimId: string) {
  if (!isValidId(claimId)) throw new NotFoundError("Request");
  const [found] = await tx.select({ openShiftId: hrOpenShiftClaims.openShiftId }).from(hrOpenShiftClaims).where(eq(hrOpenShiftClaims._id, claimId)).limit(1);
  if (!found) throw new NotFoundError("Request");
  const open = await lockedOpen(tx, found.openShiftId);
  const [claim] = await tx.select().from(hrOpenShiftClaims).where(eq(hrOpenShiftClaims._id, claimId)).for("update");
  if (!claim) throw new NotFoundError("Request");
  return { claim, open };
}

/**
 * A manager gives a place to someone who asked. They may pass over leave,
 * availability or a labour reminder (the screen shows the reason); never an
 * overlap or a day outside the employment.
 */
export async function assignClaim(viewer: OpenShiftManager, claimId: string): Promise<OpenShiftView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  const result = await withTransaction("hr.open-shift.assign", async (tx) => {
    const { claim, open } = await lockedClaim(tx, claimId);
    assertLocationAccess(scope, open.locationId);
    if (claim.status !== "asked") throw new ApiError("This request was answered already", 409, "OPEN_SHIFT_CLAIM_CLOSED");
    if (open.status !== "posted") throw new ApiError("This open shift is no longer open", 409, "OPEN_SHIFT_CLOSED");
    const reason = (await eligibilityOf(tx, open, [claim.employeeId])).get(claim.employeeId) ?? null;
    if (!managerMayAssign(reason)) throw notEligible("They cannot take this shift", reason);
    const given = await give(tx, open, claim, { id: viewer.id, name: viewer.name });
    return { open, employeeId: claim.employeeId, ...given };
  });
  const name = await branchName(getDb(), result.open.locationId);
  await auditOpen(viewer.audit, "STATUS_CHANGE", result.open, name, `Gave an open shift at ${name} on ${result.open.day}`, { status: result.filled ? "filled" : "posted", employeeId: result.employeeId });
  await notifyOpenShiftAssigned({ openShiftId: result.open._id, assigned: [result.employeeId], passedOver: result.passedOver });
  return (await viewsOf(getDb(), await getDb().select().from(hrOpenShifts).where(eq(hrOpenShifts._id, result.open._id)), true))[0]!;
}

/** A manager turns down someone who asked. */
export async function declineClaim(viewer: OpenShiftManager, claimId: string): Promise<OpenShiftView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  const result = await withTransaction("hr.open-shift.decline", async (tx) => {
    const { claim, open } = await lockedClaim(tx, claimId);
    assertLocationAccess(scope, open.locationId);
    if (claim.status !== "asked") throw new ApiError("This request was answered already", 409, "OPEN_SHIFT_CLAIM_CLOSED");
    await tx
      .update(hrOpenShiftClaims)
      .set({ status: "declined", decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: new Date() })
      .where(eq(hrOpenShiftClaims._id, claim._id));
    return { open, employeeId: claim.employeeId };
  });
  const name = await branchName(getDb(), result.open.locationId);
  await auditOpen(viewer.audit, "STATUS_CHANGE", result.open, name, `Turned down a request for an open shift at ${name} on ${result.open.day}`, { employeeId: result.employeeId, claim: "declined" });
  await notifyOpenShiftAssigned({ openShiftId: result.open._id, assigned: [], passedOver: [result.employeeId] });
  return (await viewsOf(getDb(), [result.open], true))[0]!;
}

// ---------------------------------------------------------------------------
// My work

/** How far ahead My work lists open shifts. */
const AHEAD_DAYS = 42;

async function myFile(userId: string) {
  const [row] = await getDb()
    .select({ _id: employees._id, code: employees.code, name: employees.name, status: employees.status, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  if (!row) throw new NotFoundError("HR file");
  return row;
}

async function myBranches(employeeId: string, homeLocationId: string): Promise<string[]> {
  const others = await getDb().select({ id: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, employeeId));
  return [...new Set([homeLocationId, ...others.map((row) => row.id)])];
}

export interface MyOpenShift extends Omit<OpenShiftView, "claims"> {
  /** Their own request, if any. */
  claim: OpenShiftClaimStatus | null;
  /** What stands in the way of their taking it now (null: nothing). */
  ineligible: OpenShiftIneligible | null;
  left: number;
  can: { ask: boolean; withdraw: boolean };
}

export interface MyOpenShifts {
  today: string;
  assign: "manager" | "first";
  openShifts: MyOpenShift[];
}

/** My work → Open shifts: those posted at their branches still to come, and those they asked for lately. */
export async function myOpenShifts(userId: string, now = new Date()): Promise<MyOpenShifts> {
  const self = await myFile(userId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(now, await branchTimeZone(self.homeLocationId, settings));
  const branches = await myBranches(self._id, self.homeLocationId);
  const mine = getDb().select({ id: hrOpenShiftClaims.openShiftId }).from(hrOpenShiftClaims).where(eq(hrOpenShiftClaims.employeeId, self._id));
  const rows = await getDb()
    .select()
    .from(hrOpenShifts)
    .where(
      and(
        lte(hrOpenShifts.day, addDays(today, AHEAD_DAYS)),
        gte(hrOpenShifts.day, addDays(today, -1)),
        or(
          and(eq(hrOpenShifts.status, "posted"), gt(hrOpenShifts.startsAt, now), inArray(hrOpenShifts.locationId, branches)),
          inArray(hrOpenShifts._id, mine),
        ),
      ),
    )
    .orderBy(asc(hrOpenShifts.startsAt), desc(hrOpenShifts._id));
  const views = await viewsOf(getDb(), rows, false);
  const claims = await claimsOf(getDb(), rows.map((row) => row._id));
  const answer: MyOpenShift[] = [];
  for (const row of rows) {
    const view = views.find((entry) => entry.id === row._id)!;
    const own = claims.find((claim) => claim.openShiftId === row._id && claim.employeeId === self._id) ?? null;
    const left = placesLeft(row.needed, claims.filter((claim) => claim.openShiftId === row._id));
    const ineligible = row.status === "posted" ? ((await eligibilityOf(getDb(), row, [self._id], now)).get(self._id) ?? null) : null;
    const { claims: _claims, ...rest } = view;
    answer.push({ ...rest, claim: own?.status ?? null, ineligible, left, can: myOpenShiftActions({ status: row.status, claim: own?.status ?? null, ineligible, left }) });
  }
  return { today, assign: hr.openShifts.assign, openShifts: answer };
}

/**
 * "I'll take it": asks for a posted open shift they may take. With "who gets
 * it" on *first* they are given it at once, if a place is still free.
 */
export async function claimOpenShift(actor: OpenShiftSelf, openShiftId: string, now = new Date()): Promise<MyOpenShift> {
  const self = await myFile(actor.userId);
  if (self.status !== "active") throw new ApiError("Only someone still employed can take a shift", 409, "EMPLOYMENT_ENDED");
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const branches = await myBranches(self._id, self.homeLocationId);
  const result = await withTransaction("hr.open-shift.claim", async (tx) => {
    const open = await lockedOpen(tx, openShiftId);
    if (!branches.includes(open.locationId) || open.status === "draft") throw new NotFoundError("Open shift");
    if (open.status !== "posted") throw new ApiError("This open shift is no longer open", 409, "OPEN_SHIFT_CLOSED");
    const all = await tx.select().from(hrOpenShiftClaims).where(eq(hrOpenShiftClaims.openShiftId, open._id));
    if (placesLeft(open.needed, all) <= 0) throw new ApiError("Every place of this shift is given", 409, "OPEN_SHIFT_FULL");
    const reason = (await eligibilityOf(tx, open, [self._id], now)).get(self._id) ?? null;
    if (reason) throw notEligible("You cannot take this shift", reason);
    const existing = all.find((claim) => claim.employeeId === self._id);
    if (existing && existing.status !== "withdrawn") throw new ApiError("You asked for this shift already", 409, "OPEN_SHIFT_ASKED");
    const [claim] = existing
      ? await tx
          .update(hrOpenShiftClaims)
          .set({ status: "asked", createdAt: now, decidedByUserId: null, decidedByName: null, decidedAt: null })
          .where(eq(hrOpenShiftClaims._id, existing._id))
          .returning()
      : await tx.insert(hrOpenShiftClaims).values({ openShiftId: open._id, employeeId: self._id, status: "asked", createdAt: now }).returning();
    if (hr.openShifts.assign !== "first") return { open, given: null };
    return { open, given: await give(tx, open, claim!, { id: actor.userId, name: actor.name }) };
  });
  const name = await branchName(getDb(), result.open.locationId);
  await auditOpen(
    actor.audit,
    "STATUS_CHANGE",
    result.open,
    name,
    result.given ? `${self.name} took an open shift at ${name} on ${result.open.day}` : `${self.name} asked for an open shift at ${name} on ${result.open.day}`,
    { claim: result.given ? "assigned" : "asked", employeeId: self._id },
  );
  if (result.given) await notifyOpenShiftAssigned({ openShiftId: result.open._id, assigned: [self._id], passedOver: result.given.passedOver });
  return (await myOpenShifts(actor.userId, now)).openShifts.find((entry) => entry.id === result.open._id)!;
}

/** Takes back a request still waiting. */
export async function withdrawClaim(actor: OpenShiftSelf, openShiftId: string, now = new Date()): Promise<MyOpenShift | null> {
  const self = await myFile(actor.userId);
  const open = await withTransaction("hr.open-shift.withdraw", async (tx) => {
    const row = await lockedOpen(tx, openShiftId);
    const [claim] = await tx
      .update(hrOpenShiftClaims)
      .set({ status: "withdrawn", decidedByUserId: actor.userId, decidedByName: actor.name, decidedAt: now })
      .where(and(eq(hrOpenShiftClaims.openShiftId, row._id), eq(hrOpenShiftClaims.employeeId, self._id), eq(hrOpenShiftClaims.status, "asked")))
      .returning({ _id: hrOpenShiftClaims._id });
    if (!claim) throw new NotFoundError("Request");
    return row;
  });
  const name = await branchName(getDb(), open.locationId);
  await auditOpen(actor.audit, "STATUS_CHANGE", open, name, `${self.name} took back a request for an open shift at ${name} on ${open.day}`, { claim: "withdrawn", employeeId: self._id });
  return (await myOpenShifts(actor.userId, now)).openShifts.find((entry) => entry.id === open._id) ?? null;
}
