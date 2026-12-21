import "server-only";

import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import { assertLocationAccess, scopeOf, type LocationScope } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { addDays } from "@/lib/dates/business-time";
import { notifySwapDecided, notifySwapRequested } from "@/lib/hr/hr-notices";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import { SHIFT_SWAP_KINDS, type ShiftSwapKind, type ShiftSwapStatus } from "@/lib/hr/hr-values";
import type { RosterViewer } from "@/lib/hr/roster";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrShifts, hrShiftSwaps, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";

/**
 * Shift swaps (docs/HRM_PLAN.md P19, §4.5): someone hands one of their
 * published shifts to a colleague, or trades it for one of the colleague's.
 *
 *   asked (pending) → the colleague accepts (accepted) → a manager approves
 *   (approved: the roster changes) — or the colleague declines, the manager
 *   refuses (rejected), or the one who asked takes it back (cancelled).
 *
 * Both people need a login: the colleague answers from their own My work. For
 * someone without a login the manager simply moves the shift on the roster.
 *
 * Only shifts still to come, published and still theirs can be offered, one
 * open swap per shift. Approving checks it all again inside one transaction:
 * each shift is still published and still with the person it was, and nobody
 * ends up with two shifts at once; then each shift's employee changes
 * (version + 1) and both people hear. A manager may act at the branches they
 * work at (`hr.manage_roster`).
 */

const OPEN: ShiftSwapStatus[] = ["pending", "accepted"];
/** How far ahead a colleague's shifts are offered for a trade. */
const TRADE_DAYS = 42;
/** How long decided swaps stay in the lists. */
const RECENT_DAYS = 30;

export const SwapRequestSchema = z
  .object({
    shiftId: z.string().min(1),
    kind: z.enum(SHIFT_SWAP_KINDS),
    toEmployeeId: z.string().min(1),
    toShiftId: z.string().min(1).nullish(),
    note: z.string().trim().max(500).nullish(),
  })
  .refine((value) => (value.kind === "swap") === Boolean(value.toShiftId), { message: "A trade names the colleague's shift; a hand-over does not", path: ["toShiftId"] });
export type SwapRequestInput = z.infer<typeof SwapRequestSchema>;

export const SwapDecisionSchema = z.object({ note: z.string().trim().max(500).nullish() });
export const SwapListQuerySchema = z.object({ locationId: z.string().min(1).optional() });
export const SwapOptionsQuerySchema = z.object({ shiftId: z.string().min(1) });

/** A shift as a swap shows it; instants as ISO strings, read on `timeZone`. */
export interface SwapShift {
  id: string;
  day: string;
  startsAt: string;
  endsAt: string;
  breakMinutes: number;
  label: string | null;
  locationId: string;
  branchName: string;
  timeZone: string;
}

export interface SwapView {
  id: string;
  kind: ShiftSwapKind;
  status: ShiftSwapStatus;
  note: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  from: { employeeId: string; code: string; name: string };
  to: { employeeId: string; code: string; name: string } | null;
  shift: SwapShift;
  toShift: SwapShift | null;
  /** Which side the signed-in person is on (My work only). */
  side: "from" | "to" | null;
  can: { accept: boolean; decline: boolean; cancel: boolean; approve: boolean; reject: boolean };
}

/** Who acts from My work: the session, never an id a request sends. */
export interface SwapSelf {
  userId: string;
  name: string;
  audit: AuditContext;
}

// ---------------------------------------------------------------------------
// Reading

const fromPeople = alias(employees, "swap_from");
const toPeople = alias(employees, "swap_to");

type SwapRow = {
  _id: string;
  kind: ShiftSwapKind;
  status: ShiftSwapStatus;
  note: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  decidedByName: string | null;
  shiftId: string;
  toShiftId: string | null;
  fromEmployeeId: string;
  fromCode: string;
  fromName: string;
  toEmployeeId: string | null;
  toCode: string | null;
  toName: string | null;
};

function swapRows(executor: Executor, where: SQL | undefined): Promise<SwapRow[]> {
  return executor
    .select({
      _id: hrShiftSwaps._id,
      kind: hrShiftSwaps.kind,
      status: hrShiftSwaps.status,
      note: hrShiftSwaps.note,
      createdAt: hrShiftSwaps.createdAt,
      decidedAt: hrShiftSwaps.decidedAt,
      decidedByName: hrShiftSwaps.decidedByName,
      shiftId: hrShiftSwaps.shiftId,
      toShiftId: hrShiftSwaps.toShiftId,
      fromEmployeeId: hrShiftSwaps.fromEmployeeId,
      fromCode: fromPeople.code,
      fromName: fromPeople.name,
      toEmployeeId: hrShiftSwaps.toEmployeeId,
      toCode: toPeople.code,
      toName: toPeople.name,
    })
    .from(hrShiftSwaps)
    .innerJoin(fromPeople, eq(fromPeople._id, hrShiftSwaps.fromEmployeeId))
    .leftJoin(toPeople, eq(toPeople._id, hrShiftSwaps.toEmployeeId))
    .where(where)
    .orderBy(desc(hrShiftSwaps.createdAt), desc(hrShiftSwaps._id)) as Promise<SwapRow[]>;
}

async function shiftsById(executor: Executor, ids: readonly string[]): Promise<Map<string, SwapShift>> {
  const unique = [...new Set(ids.filter(isValidId))];
  if (unique.length === 0) return new Map();
  const rows = await executor
    .select({
      id: hrShifts._id,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      breakMinutes: hrShifts.breakMinutes,
      label: hrShifts.label,
      locationId: hrShifts.locationId,
      branchName: locations.name,
    })
    .from(hrShifts)
    .innerJoin(locations, eq(locations._id, hrShifts.locationId))
    .where(inArray(hrShifts._id, unique));
  const zones = await branchTimeZones([...new Set(rows.map((row) => row.locationId))]);
  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), timeZone: zones.get(row.locationId) ?? "UTC" },
    ]),
  );
}

async function viewsOf(rows: readonly SwapRow[], side: (row: SwapRow) => SwapView["side"], can: (row: SwapRow, side: SwapView["side"]) => SwapView["can"]): Promise<SwapView[]> {
  const shifts = await shiftsById(getDb(), rows.flatMap((row) => [row.shiftId, ...(row.toShiftId ? [row.toShiftId] : [])]));
  return rows
    .filter((row) => shifts.has(row.shiftId))
    .map((row) => {
      const mine = side(row);
      return {
        id: row._id,
        kind: row.kind,
        status: row.status,
        note: row.note,
        createdAt: row.createdAt.toISOString(),
        decidedAt: row.decidedAt?.toISOString() ?? null,
        decidedByName: row.decidedByName,
        from: { employeeId: row.fromEmployeeId, code: row.fromCode, name: row.fromName },
        to: row.toEmployeeId ? { employeeId: row.toEmployeeId, code: row.toCode ?? "", name: row.toName ?? "" } : null,
        shift: shifts.get(row.shiftId)!,
        toShift: row.toShiftId ? (shifts.get(row.toShiftId) ?? null) : null,
        side: mine,
        can: can(row, mine),
      };
    });
}

/** The session's HR file: active, with a login. */
async function me(userId: string, executor: Executor = getDb()) {
  const [row] = await executor
    .select({ _id: employees._id, code: employees.code, name: employees.name, status: employees.status, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  if (!row) throw new NotFoundError("HR file");
  return row;
}

/** The branches someone works at: home and the others. */
async function branchesOf(executor: Executor, employeeId: string, homeLocationId: string): Promise<string[]> {
  const others = await executor.select({ id: employeeLocations.locationId }).from(employeeLocations).where(eq(employeeLocations.employeeId, employeeId));
  return [homeLocationId, ...others.map((row) => row.id)];
}

/** People who work at a branch: home there, or one of their other branches. */
function worksAt(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    sql`exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${employeeLocations.locationId} = ${locationId})`,
  )!;
}

function recent(now: Date): SQL {
  return or(inArray(hrShiftSwaps.status, OPEN), gte(hrShiftSwaps.updatedAt, new Date(now.getTime() - RECENT_DAYS * 86_400_000)))!;
}

export interface MySwaps {
  today: string;
  swaps: SwapView[];
  /** Their shifts still to come with no open swap: what they may offer. */
  shifts: SwapShift[];
}

/** My work → Shift swaps: the swaps they asked for or were asked, and the shifts they may offer. */
export async function mySwaps(userId: string, now = new Date()): Promise<MySwaps> {
  const self = await me(userId);
  const today = hrDay(now, await branchTimeZone(self.homeLocationId));
  const rows = await swapRows(getDb(), and(or(eq(hrShiftSwaps.fromEmployeeId, self._id), eq(hrShiftSwaps.toEmployeeId, self._id)), recent(now)));
  const swaps = await viewsOf(
    rows,
    (row) => (row.fromEmployeeId === self._id ? "from" : "to"),
    (row, side) => ({
      accept: side === "to" && row.status === "pending",
      decline: side === "to" && row.status === "pending",
      cancel: side === "from" && OPEN.includes(row.status),
      approve: false,
      reject: false,
    }),
  );
  const offered = new Set(rows.filter((row) => OPEN.includes(row.status)).flatMap((row) => [row.shiftId, row.toShiftId ?? ""]));
  const mine = await getDb()
    .select({ id: hrShifts._id })
    .from(hrShifts)
    .where(and(eq(hrShifts.employeeId, self._id), eq(hrShifts.status, "published"), gt(hrShifts.startsAt, now), lt(hrShifts.day, addDays(today, TRADE_DAYS + 1))))
    .orderBy(asc(hrShifts.startsAt));
  const shifts = await shiftsById(
    getDb(),
    mine.map((row) => row.id).filter((id) => !offered.has(id)),
  );
  return { today, swaps, shifts: [...shifts.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt)) };
}

export interface SwapColleague {
  employeeId: string;
  code: string;
  name: string;
  /** Their shifts still to come at a branch the asker works at, with no open swap: what a trade may take. */
  shifts: SwapShift[];
}

/** Whom a shift may go to: colleagues with a login who work at its branch. */
export async function swapOptions(userId: string, shiftId: string, now = new Date()): Promise<{ shift: SwapShift; colleagues: SwapColleague[] }> {
  const self = await me(userId);
  const shift = await ownShift(getDb(), self._id, shiftId, now);
  const [view] = (await shiftsById(getDb(), [shift._id])).values();
  const people = await getDb()
    .select({ _id: employees._id, code: employees.code, name: employees.name })
    .from(employees)
    .where(and(ne(employees._id, self._id), eq(employees.status, "active"), isNotNull(employees.userId), worksAt(shift.locationId)))
    .orderBy(asc(employees.name), asc(employees._id));
  if (people.length === 0) return { shift: view!, colleagues: [] };
  const myBranches = await branchesOf(getDb(), self._id, self.homeLocationId);
  const today = hrDay(now, await branchTimeZone(self.homeLocationId));
  const theirs = await getDb()
    .select({ id: hrShifts._id, employeeId: hrShifts.employeeId })
    .from(hrShifts)
    .where(
      and(
        inArray(hrShifts.employeeId, people.map((person) => person._id)),
        eq(hrShifts.status, "published"),
        gt(hrShifts.startsAt, now),
        lt(hrShifts.day, addDays(today, TRADE_DAYS + 1)),
        inArray(hrShifts.locationId, myBranches),
        sql`not exists (select 1 from ${hrShiftSwaps} where (${hrShiftSwaps.shiftId} = ${hrShifts._id} or ${hrShiftSwaps.toShiftId} = ${hrShifts._id}) and ${inArray(hrShiftSwaps.status, OPEN)})`,
      ),
    )
    .orderBy(asc(hrShifts.startsAt));
  const views = await shiftsById(getDb(), theirs.map((row) => row.id));
  return {
    shift: view!,
    colleagues: people.map((person) => ({
      employeeId: person._id,
      code: person.code,
      name: person.name,
      shifts: theirs.filter((row) => row.employeeId === person._id).map((row) => views.get(row.id)!).filter(Boolean),
    })),
  };
}

// ---------------------------------------------------------------------------
// Asking and answering (My work)

async function lockedShift(tx: Executor, shiftId: string) {
  if (!isValidId(shiftId)) return null;
  const [row] = await tx
    .select({ _id: hrShifts._id, employeeId: hrShifts.employeeId, locationId: hrShifts.locationId, day: hrShifts.day, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt, status: hrShifts.status })
    .from(hrShifts)
    .where(eq(hrShifts._id, shiftId))
    .for("update");
  return row ?? null;
}

/** One of their own published shifts still to come; 404 for anything else. */
async function ownShift(executor: Executor, employeeId: string, shiftId: string, now: Date) {
  const shift = await lockedShift(executor, shiftId);
  if (!shift || shift.employeeId !== employeeId || shift.status !== "published") throw new NotFoundError("Shift");
  if (shift.startsAt.getTime() <= now.getTime()) throw new ApiError("This shift has started already", 409, "SWAP_STARTED");
  return shift;
}

async function hasOpenSwap(executor: Executor, shiftIds: readonly string[], except?: string): Promise<boolean> {
  const [row] = await executor
    .select({ _id: hrShiftSwaps._id })
    .from(hrShiftSwaps)
    .where(
      and(
        or(inArray(hrShiftSwaps.shiftId, [...shiftIds]), inArray(hrShiftSwaps.toShiftId, [...shiftIds])),
        inArray(hrShiftSwaps.status, OPEN),
        except ? ne(hrShiftSwaps._id, except) : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function auditSwap(context: AuditContext, swapId: string, name: string, summary: string, after: Record<string, unknown>) {
  await audit(context, { action: "STATUS_CHANGE", resource: "shiftSwap", resourceId: swapId, resourceName: name, changes: { after, summary } });
}

/** Asks a colleague to take a shift, or to trade it for one of theirs. */
export async function requestSwap(actor: SwapSelf, input: SwapRequestInput, now = new Date()): Promise<SwapView> {
  const self = await me(actor.userId);
  if (self.status !== "active") throw new ApiError("Only someone still employed can offer a shift", 409, "EMPLOYMENT_ENDED");
  if (input.toEmployeeId === self._id) throw new ValidationError({ toEmployeeId: ["Choose a colleague"] });
  const id = await withTransaction("hr.swap.request", async (tx) => {
    const shift = await ownShift(tx, self._id, input.shiftId, now);
    const [colleague] = await tx
      .select({ _id: employees._id, name: employees.name })
      .from(employees)
      .where(and(eq(employees._id, input.toEmployeeId), eq(employees.status, "active"), isNotNull(employees.userId), worksAt(shift.locationId)))
      .limit(1);
    if (!colleague) throw new ValidationError({ toEmployeeId: ["They do not work at this shift's branch, or cannot answer (no login)"] });
    let toShiftId: string | null = null;
    if (input.kind === "swap") {
      const theirs = await lockedShift(tx, input.toShiftId!);
      if (!theirs || theirs.employeeId !== colleague._id || theirs.status !== "published") throw new ValidationError({ toShiftId: ["That shift is not theirs"] });
      if (theirs.startsAt.getTime() <= now.getTime()) throw new ApiError("Their shift has started already", 409, "SWAP_STARTED");
      if (!(await branchesOf(tx, self._id, self.homeLocationId)).includes(theirs.locationId)) {
        throw new ValidationError({ toShiftId: ["You do not work at that shift's branch"] });
      }
      toShiftId = theirs._id;
    }
    if (await hasOpenSwap(tx, [shift._id, ...(toShiftId ? [toShiftId] : [])])) {
      throw new ApiError("One of these shifts is in another swap already", 409, "SWAP_OPEN");
    }
    const [row] = await tx
      .insert(hrShiftSwaps)
      .values({ shiftId: shift._id, fromEmployeeId: self._id, toEmployeeId: colleague._id, kind: input.kind, toShiftId, note: input.note || null })
      .returning({ _id: hrShiftSwaps._id });
    return row!._id;
  });
  await auditSwap(actor.audit, id, `${self.code} ${self.name}`, `${self.name} asked for a shift ${input.kind === "swap" ? "trade" : "hand-over"}`, { status: "pending", kind: input.kind, toEmployeeId: input.toEmployeeId });
  await notifySwapRequested({ swapId: id, stage: "colleague" });
  return (await mySwaps(actor.userId, now)).swaps.find((swap) => swap.id === id)!;
}

/** The swap row, locked, when the signed-in person is on the given side. */
async function mySwapRow(tx: Tx, employeeId: string, swapId: string, side: "from" | "to") {
  if (!isValidId(swapId)) throw new NotFoundError("Shift swap");
  const [row] = await tx.select().from(hrShiftSwaps).where(eq(hrShiftSwaps._id, swapId)).for("update");
  const theirs = row && (side === "from" ? row.fromEmployeeId === employeeId : row.toEmployeeId === employeeId);
  if (!row || !theirs) throw new NotFoundError("Shift swap");
  return row;
}

function closedError(): ApiError {
  return new ApiError("This swap was answered already", 409, "SWAP_CLOSED");
}

/** The colleague says yes: the swap goes to the managers. */
export async function acceptSwap(actor: SwapSelf, swapId: string, now = new Date()): Promise<SwapView> {
  const self = await me(actor.userId);
  if (self.status !== "active") throw new ApiError("Only someone still employed can take a shift", 409, "EMPLOYMENT_ENDED");
  await withTransaction("hr.swap.accept", async (tx) => {
    const row = await mySwapRow(tx, self._id, swapId, "to");
    if (row.status !== "pending") throw closedError();
    await tx.update(hrShiftSwaps).set({ status: "accepted", updatedAt: now }).where(eq(hrShiftSwaps._id, row._id));
  });
  await auditSwap(actor.audit, swapId, `${self.code} ${self.name}`, `${self.name} accepted a shift swap`, { status: "accepted" });
  await notifySwapRequested({ swapId, stage: "manager" });
  return (await mySwaps(actor.userId, now)).swaps.find((swap) => swap.id === swapId)!;
}

/** The colleague says no. */
export async function declineSwap(actor: SwapSelf, swapId: string, input: { note?: string | null }, now = new Date()): Promise<SwapView> {
  const self = await me(actor.userId);
  await withTransaction("hr.swap.decline", async (tx) => {
    const row = await mySwapRow(tx, self._id, swapId, "to");
    if (row.status !== "pending") throw closedError();
    await tx
      .update(hrShiftSwaps)
      .set({ status: "rejected", decidedByUserId: actor.userId, decidedByName: actor.name, decidedAt: now, updatedAt: now, ...(input.note ? { note: input.note } : {}) })
      .where(eq(hrShiftSwaps._id, row._id));
  });
  await auditSwap(actor.audit, swapId, `${self.code} ${self.name}`, `${self.name} declined a shift swap`, { status: "rejected" });
  await notifySwapDecided({ swapId });
  return (await mySwaps(actor.userId, now)).swaps.find((swap) => swap.id === swapId)!;
}

/** The one who asked takes it back, while nobody has approved it. */
export async function cancelSwap(actor: SwapSelf, swapId: string, now = new Date()): Promise<SwapView> {
  const self = await me(actor.userId);
  await withTransaction("hr.swap.cancel", async (tx) => {
    const row = await mySwapRow(tx, self._id, swapId, "from");
    if (!OPEN.includes(row.status)) throw closedError();
    await tx
      .update(hrShiftSwaps)
      .set({ status: "cancelled", decidedByUserId: actor.userId, decidedByName: actor.name, decidedAt: now, updatedAt: now })
      .where(eq(hrShiftSwaps._id, row._id));
  });
  await auditSwap(actor.audit, swapId, `${self.code} ${self.name}`, `${self.name} cancelled a shift swap they asked for`, { status: "cancelled" });
  await notifySwapDecided({ swapId });
  return (await mySwaps(actor.userId, now)).swaps.find((swap) => swap.id === swapId)!;
}

// ---------------------------------------------------------------------------
// The roster's side (managers)

const mayManage = (viewer: Pick<RosterViewer, "permissions">) => hasPermission(viewer.permissions, "hr.manage_roster");

/** The swaps at a branch: the open ones, and those decided lately. */
export async function branchSwaps(viewer: RosterViewer, input: { locationId?: string }, now = new Date()): Promise<SwapView[]> {
  const scope = scopeOf(viewer);
  if (input.locationId) assertLocationAccess(scope, input.locationId);
  const branches = input.locationId ? [input.locationId] : scope.locationIds;
  if (branches && branches.length === 0) return [];
  const atBranches = branches
    ? sql`${hrShiftSwaps.shiftId} in (select ${hrShifts._id} from ${hrShifts} where ${inArray(hrShifts.locationId, [...branches])})`
    : undefined;
  const rows = await swapRows(getDb(), and(atBranches, recent(now)));
  const manage = mayManage(viewer);
  return viewsOf(
    rows,
    () => null,
    (row) => ({ accept: false, decline: false, cancel: false, approve: manage && row.status === "accepted", reject: manage && OPEN.includes(row.status) }),
  );
}

async function managedSwap(tx: Tx, scope: LocationScope, swapId: string) {
  if (!isValidId(swapId)) throw new NotFoundError("Shift swap");
  const [row] = await tx.select().from(hrShiftSwaps).where(eq(hrShiftSwaps._id, swapId)).for("update");
  if (!row) throw new NotFoundError("Shift swap");
  const shift = await lockedShift(tx, row.shiftId);
  if (!shift) throw new NotFoundError("Shift swap");
  assertLocationAccess(scope, shift.locationId);
  return { row, shift };
}

/** Whether someone has another shift (not cancelled) overlapping these times, leaving out the ones named. */
async function overlaps(tx: Tx, employeeId: string, startsAt: Date, endsAt: Date, except: readonly string[]): Promise<boolean> {
  const [row] = await tx
    .select({ _id: hrShifts._id })
    .from(hrShifts)
    .where(
      and(
        eq(hrShifts.employeeId, employeeId),
        ne(hrShifts.status, "cancelled"),
        lt(hrShifts.startsAt, endsAt),
        gt(hrShifts.endsAt, startsAt),
        except.length > 0 ? sql`${hrShifts._id} not in (${sql.join(except.map((id) => sql`${id}`), sql`, `)})` : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function employedOn(tx: Tx, employeeId: string, day: string): Promise<boolean> {
  const [row] = await tx
    .select({ _id: employees._id })
    .from(employees)
    .where(and(eq(employees._id, employeeId), eq(employees.status, "active"), sql`${employees.hireDate} <= ${day}`, sql`(${employees.endDate} is null or ${employees.endDate} >= ${day})`))
    .limit(1);
  return Boolean(row);
}

/**
 * Approves an accepted swap: the shift goes to the colleague (and, in a
 * trade, the colleague's shift to the one who asked), in one transaction.
 */
export async function approveSwap(viewer: RosterViewer & { audit: AuditContext }, swapId: string, input: { note?: string | null }, now = new Date()): Promise<SwapView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  const names = await withTransaction("hr.swap.approve", async (tx) => {
    const { row, shift } = await managedSwap(tx, scope, swapId);
    if (row.status !== "accepted") {
      throw new ApiError(row.status === "pending" ? "The colleague has not accepted yet" : "This swap was decided already", 409, row.status === "pending" ? "SWAP_NOT_ACCEPTED" : "SWAP_CLOSED");
    }
    const changed = () => new ApiError("A shift in this swap changed since it was asked for: refuse it and ask again", 409, "SWAP_STALE");
    if (shift.status !== "published" || shift.employeeId !== row.fromEmployeeId || !row.toEmployeeId) throw changed();
    if (shift.startsAt.getTime() <= now.getTime()) throw new ApiError("This shift has started already", 409, "SWAP_STARTED");
    const theirs = row.toShiftId ? await lockedShift(tx, row.toShiftId) : null;
    if (row.toShiftId) {
      if (!theirs || theirs.status !== "published" || theirs.employeeId !== row.toEmployeeId) throw changed();
      assertLocationAccess(scope, theirs.locationId);
      if (theirs.startsAt.getTime() <= now.getTime()) throw new ApiError("Their shift has started already", 409, "SWAP_STARTED");
    }
    if (!(await employedOn(tx, row.toEmployeeId, shift.day)) || (theirs && !(await employedOn(tx, row.fromEmployeeId, theirs.day)))) {
      throw new ApiError("One of them is not employed on that day", 409, "SWAP_NOT_EMPLOYED");
    }
    const swapped = [shift._id, ...(theirs ? [theirs._id] : [])];
    if (
      (await overlaps(tx, row.toEmployeeId, shift.startsAt, shift.endsAt, swapped)) ||
      (theirs && (await overlaps(tx, row.fromEmployeeId, theirs.startsAt, theirs.endsAt, swapped)))
    ) {
      throw new ApiError("That would give someone two shifts at once", 409, "SWAP_OVERLAP");
    }
    await tx.update(hrShifts).set({ employeeId: row.toEmployeeId, version: sql`${hrShifts.version} + 1`, updatedAt: now }).where(eq(hrShifts._id, shift._id));
    if (theirs) await tx.update(hrShifts).set({ employeeId: row.fromEmployeeId, version: sql`${hrShifts.version} + 1`, updatedAt: now }).where(eq(hrShifts._id, theirs._id));
    await tx
      .update(hrShiftSwaps)
      .set({ status: "approved", decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: now, updatedAt: now, ...(input.note ? { note: input.note } : {}) })
      .where(eq(hrShiftSwaps._id, row._id));
    const people = await tx.select({ _id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, [row.fromEmployeeId, row.toEmployeeId]));
    const nameOf = new Map(people.map((person) => [person._id, person.name]));
    return { from: nameOf.get(row.fromEmployeeId) ?? "", to: nameOf.get(row.toEmployeeId) ?? "", day: shift.day, kind: row.kind };
  });
  await auditSwap(
    viewer.audit,
    swapId,
    `${names.from} → ${names.to}`,
    `Approved a shift ${names.kind === "swap" ? "trade" : "hand-over"}: ${names.from}'s shift on ${names.day} goes to ${names.to}`,
    { status: "approved" },
  );
  await notifySwapDecided({ swapId });
  const [view] = (await branchSwaps(viewer, {}, now)).filter((swap) => swap.id === swapId);
  return view!;
}

/** Refuses a swap still open. */
export async function rejectSwap(viewer: RosterViewer & { audit: AuditContext }, swapId: string, input: { note?: string | null }, now = new Date()): Promise<SwapView> {
  if (!mayManage(viewer)) throw new AuthorizationError("You cannot change the roster");
  const scope = scopeOf(viewer);
  await withTransaction("hr.swap.reject", async (tx) => {
    const { row } = await managedSwap(tx, scope, swapId);
    if (!OPEN.includes(row.status)) throw closedError();
    await tx
      .update(hrShiftSwaps)
      .set({ status: "rejected", decidedByUserId: viewer.id, decidedByName: viewer.name, decidedAt: now, updatedAt: now, ...(input.note ? { note: input.note } : {}) })
      .where(eq(hrShiftSwaps._id, row._id));
  });
  await auditSwap(viewer.audit, swapId, swapId, `Refused a shift swap${input.note ? `: ${input.note}` : ""}`, { status: "rejected" });
  await notifySwapDecided({ swapId });
  const [view] = (await branchSwaps(viewer, {}, now)).filter((swap) => swap.id === swapId);
  return view!;
}

