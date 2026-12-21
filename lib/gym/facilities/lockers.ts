import { and, asc, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_LOCKER_LOCKS, gymDeposits, gymFacilities, gymLockerAssignments, gymLockers, locations, type GymLockerHolder, type GymLockerLock, type GymLockerStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { canAccessLocation } from "../../access/scope";
import { AuthorizationError, ConflictError, NotFoundError, uniqueViolationConstraint } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, isDay, numberIn, optionalId, problemsBag, READ_ACCESS, requireAny, requireBranch, shopToday, textOrNull, WRITE_FACILITIES, WRITE_LOCKERS, type GymViewer } from "../gym-access";
import { chargeDeposit, refundDeposit } from "../money/deposits";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Facility, locker and reports"): lockers by branch (and the facility they stand in),
 * opened by a key, a code or a card. A locker is given to a member (to a day) or a day user (a customer, or just a name,
 * for the day) with its key no. or code, and a security deposit through D-779's deposits (a liability until refunded or
 * kept, posted after commit by the gym money ledger); released when given back, the deposit refunded with it when asked.
 *
 * One active assignment per locker: the locker's row is locked while it is given, and a unique index on the active
 * assignment refuses a second one (409 `locker_taken`) even from two desks at once. A locker out of order or removed is not
 * given. Set up with `gym.facilities`; given and released with `gym.lockers`; a deposit needs `gym.money` as well.
 */

export interface LockerAssignmentView {
  id: string;
  lockerId: string;
  lockerNumber: string;
  holder: GymLockerHolder;
  customer: { id: string; name: string } | null;
  dayName: string | null;
  startsAt: string;
  untilOn: string | null;
  keyNo: string | null;
  code: string | null;
  deposit: { id: string; amount: number; status: string } | null;
  status: "active" | "released";
  releasedAt: string | null;
  releaseNote: string | null;
  overdue: boolean;
}

export interface LockerView {
  id: string;
  number: string;
  locationId: string;
  locationName: string | null;
  facilityId: string | null;
  facilityName: string | null;
  lock: GymLockerLock;
  status: GymLockerStatus;
  note: string | null;
  current: LockerAssignmentView | null;
}

async function assignmentViews(where: SQL, limit: number): Promise<LockerAssignmentView[]> {
  const today = await shopToday();
  const rows = await db
    .select({ assignment: gymLockerAssignments, number: gymLockers.number, customerName: customers.name, deposit: { id: gymDeposits._id, amount: gymDeposits.amount, status: gymDeposits.status } })
    .from(gymLockerAssignments)
    .innerJoin(gymLockers, eq(gymLockers._id, gymLockerAssignments.lockerId))
    .leftJoin(customers, eq(customers._id, gymLockerAssignments.customerId))
    .leftJoin(gymDeposits, eq(gymDeposits._id, gymLockerAssignments.depositId))
    .where(where)
    .orderBy(desc(gymLockerAssignments.startsAt))
    .limit(limit);
  return rows.map(({ assignment, number, customerName, deposit }) => ({
    id: assignment._id,
    lockerId: assignment.lockerId,
    lockerNumber: number,
    holder: assignment.holder,
    customer: assignment.customerId ? { id: assignment.customerId, name: customerName ?? "Customer" } : null,
    dayName: assignment.dayName ?? null,
    startsAt: assignment.startsAt.toISOString(),
    untilOn: assignment.untilOn ?? null,
    keyNo: assignment.keyNo ?? null,
    code: assignment.code ?? null,
    deposit: deposit?.id ? { id: deposit.id, amount: Number(deposit.amount), status: String(deposit.status) } : null,
    status: assignment.status,
    releasedAt: assignment.releasedAt?.toISOString() ?? null,
    releaseNote: assignment.releaseNote ?? null,
    overdue: assignment.status === "active" && assignment.untilOn !== null && assignment.untilOn < today,
  }));
}

const lockerScope = (viewer: GymViewer): SQL | null => (viewer.scope.locationIds === null ? null : viewer.scope.locationIds.length ? inArray(gymLockers.locationId, [...viewer.scope.locationIds]) : sql`false`);

/** The lockers in the asker's branches with who holds each now; `state` narrows to free, taken or out of order. ≤ 1000. */
export async function listLockers(query: { locationId?: string; facilityId?: string; state?: "free" | "taken" | "out_of_order" }, viewer: GymViewer): Promise<LockerView[]> {
  requireAny(viewer, READ_ACCESS);
  const where: SQL[] = [ne(gymLockers.status, "removed")];
  const scope = lockerScope(viewer);
  if (scope) where.push(scope);
  if (query.locationId) where.push(eq(gymLockers.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.facilityId) where.push(eq(gymLockers.facilityId, idOrNotFound(query.facilityId, "Facility")));
  const rows = await db
    .select({ locker: gymLockers, locationName: locations.name, facilityName: gymFacilities.name })
    .from(gymLockers)
    .leftJoin(locations, eq(locations._id, gymLockers.locationId))
    .leftJoin(gymFacilities, eq(gymFacilities._id, gymLockers.facilityId))
    .where(and(...where))
    .orderBy(asc(gymLockers.locationId), sql`length(${gymLockers.number})`, asc(gymLockers.number))
    .limit(1000);
  const ids = rows.map((row) => row.locker._id);
  const current = ids.length ? await assignmentViews(and(inArray(gymLockerAssignments.lockerId, ids), eq(gymLockerAssignments.status, "active"))!, 1000) : [];
  const byLocker = new Map(current.map((assignment) => [assignment.lockerId, assignment]));
  const views = rows.map(({ locker, locationName, facilityName }) => ({
    id: locker._id,
    number: locker.number,
    locationId: locker.locationId,
    locationName: locationName ?? null,
    facilityId: locker.facilityId ?? null,
    facilityName: facilityName ?? null,
    lock: locker.lock,
    status: locker.status,
    note: locker.note ?? null,
    current: byLocker.get(locker._id) ?? null,
  }));
  if (query.state === "free") return views.filter((view) => view.status === "available" && !view.current);
  if (query.state === "taken") return views.filter((view) => view.current);
  if (query.state === "out_of_order") return views.filter((view) => view.status === "out_of_order");
  return views;
}

async function readLocker(id: string, viewer: GymViewer): Promise<LockerView> {
  const [row] = await db.select({ locationId: gymLockers.locationId }).from(gymLockers).where(eq(gymLockers._id, id)).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Locker");
  const view = (await listLockers({ locationId: row.locationId }, viewer)).find((locker) => locker.id === id);
  if (!view) throw new NotFoundError("Locker");
  return view;
}

async function checkFacility(facilityId: string | null, locationId: string): Promise<void> {
  if (!facilityId) return;
  const [facility] = await db.select({ locationId: gymFacilities.locationId, status: gymFacilities.status }).from(gymFacilities).where(eq(gymFacilities._id, facilityId)).limit(1);
  if (!facility || facility.status === "removed") throw new NotFoundError("Facility");
  if (facility.locationId !== locationId) failIf({ facilityId: ["This facility is at another branch"] });
}

const takenNumber = () => new ConflictError("The branch has a locker of this number", { gymRefusal: "locker_number_taken" });

/** Makes lockers at a branch: the numbers listed, or `from`–`to` with a prefix ("B-1" … "B-40"). Up to 500, all or none. */
export async function createLockers(input: { locationId: string; facilityId?: string | null; numbers?: string[]; from?: number; to?: number; prefix?: string | null; lock?: string | null }, viewer: GymViewer): Promise<LockerView[]> {
  requireAny(viewer, WRITE_FACILITIES);
  const { problems, add } = problemsBag();
  const locationId = optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const facilityId = optionalId(input.facilityId, "facilityId", add);
  const lock = input.lock ?? "key";
  if (!(GYM_LOCKER_LOCKS as readonly string[]).includes(lock)) add("lock", "key, code or card");
  let numbers: string[] = [];
  if (Array.isArray(input.numbers) && input.numbers.length) numbers = input.numbers.map((number) => clean(number).slice(0, 20)).filter(Boolean);
  else {
    const from = numberIn(input.from, "from", { min: 0, max: 100_000 }, add);
    const to = numberIn(input.to, "to", { min: 0, max: 100_000 }, add);
    if (from === null || to === null || !Number.isInteger(from) || !Number.isInteger(to) || to < from) add("numbers", "The lockers' numbers, or from and to");
    else {
      const prefix = clean(input.prefix).slice(0, 10);
      for (let number = from; number <= to; number += 1) numbers.push(`${prefix}${number}`);
    }
  }
  if (numbers.length > 500) add("numbers", "At most 500 at once");
  if (new Set(numbers.map((number) => number.toLowerCase())).size !== numbers.length) add("numbers", "A number is listed twice");
  failIf(problems);
  requireBranch(viewer, locationId!);
  await checkFacility(facilityId, locationId!);
  try {
    const rows = await db
      .insert(gymLockers)
      .values(numbers.map((number) => ({ locationId: locationId!, facilityId, number, lock: lock as GymLockerLock, createdBy: actorId(viewer) })))
      .returning({ id: gymLockers._id });
    const made = new Set(rows.map((row) => row.id));
    return (await listLockers({ locationId: locationId! }, viewer)).filter((locker) => made.has(locker.id));
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_lockers_number_key") throw takenNumber();
    throw error;
  }
}

/** Changes a locker's number, facility, lock, note, or puts it out of order (refused while it is given) and back. */
export async function updateLocker(id: string, input: { number?: string; facilityId?: string | null; lock?: string; note?: string | null; status?: "available" | "out_of_order" }, viewer: GymViewer): Promise<LockerView> {
  requireAny(viewer, WRITE_FACILITIES);
  const lockerId = idOrNotFound(id, "Locker");
  const { problems, add } = problemsBag();
  if (input.lock !== undefined && !(GYM_LOCKER_LOCKS as readonly string[]).includes(input.lock)) add("lock", "key, code or card");
  if (input.status !== undefined && input.status !== "available" && input.status !== "out_of_order") add("status", "available or out_of_order");
  const number = input.number === undefined ? undefined : clean(input.number).slice(0, 20);
  if (number === "") add("number", "The locker's number");
  const facilityId = input.facilityId === undefined ? undefined : optionalId(input.facilityId, "facilityId", add);
  failIf(problems);
  try {
    await withTransaction("gym.lockers.update", async (tx) => {
      const [locker] = await tx.select().from(gymLockers).where(eq(gymLockers._id, lockerId)).for("update").limit(1);
      if (!locker || locker.status === "removed" || !canAccessLocation(viewer.scope, locker.locationId)) throw new NotFoundError("Locker");
      if (facilityId !== undefined) await checkFacility(facilityId, locker.locationId);
      if (input.status === "out_of_order") {
        const [held] = await tx.select({ id: gymLockerAssignments._id }).from(gymLockerAssignments).where(and(eq(gymLockerAssignments.lockerId, lockerId), eq(gymLockerAssignments.status, "active"))).limit(1);
        if (held) throw new ConflictError("Release the locker first", { gymRefusal: "locker_in_use" });
      }
      await tx
        .update(gymLockers)
        .set({
          ...(number !== undefined ? { number } : {}),
          ...(facilityId !== undefined ? { facilityId } : {}),
          ...(input.lock !== undefined ? { lock: input.lock as GymLockerLock } : {}),
          ...(input.note !== undefined ? { note: textOrNull(input.note, 300) } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(gymLockers._id, lockerId));
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_lockers_number_key") throw takenNumber();
    throw error;
  }
  return readLocker(lockerId, viewer);
}

/** A locker taken out of use for good (kept as `removed`); refused while it is given. */
export async function removeLocker(id: string, viewer: GymViewer): Promise<{ id: string; status: "removed" }> {
  requireAny(viewer, WRITE_FACILITIES);
  const lockerId = idOrNotFound(id, "Locker");
  await withTransaction("gym.lockers.remove", async (tx) => {
    const [locker] = await tx.select().from(gymLockers).where(eq(gymLockers._id, lockerId)).for("update").limit(1);
    if (!locker || locker.status === "removed" || !canAccessLocation(viewer.scope, locker.locationId)) throw new NotFoundError("Locker");
    const [held] = await tx.select({ id: gymLockerAssignments._id }).from(gymLockerAssignments).where(and(eq(gymLockerAssignments.lockerId, lockerId), eq(gymLockerAssignments.status, "active"))).limit(1);
    if (held) throw new ConflictError("Release the locker first", { gymRefusal: "locker_in_use" });
    await tx.update(gymLockers).set({ status: "removed", updatedAt: new Date() }).where(eq(gymLockers._id, lockerId));
  });
  return { id: lockerId, status: "removed" };
}

export interface AssignLockerInput {
  holder: string;
  customerId?: string | null;
  dayName?: string | null;
  untilOn?: string | null;
  keyNo?: string | null;
  code?: string | null;
  /** A deposit already taken (held, the same customer's). */
  depositId?: string | null;
  /** Take a deposit now (needs `gym.money`): its amount and how it is paid. */
  deposit?: { amount: number | string; method: string; registerSessionId?: string | null } | null;
  requestKey?: string | null;
}

const lockerTaken = () => new ConflictError("This locker is already given", { gymRefusal: "locker_taken" });

/** Gives a locker (see the module comment). A retry with the same request key answers the assignment already made. */
export async function assignLocker(id: string, input: AssignLockerInput, viewer: GymViewer): Promise<LockerAssignmentView> {
  requireAny(viewer, WRITE_LOCKERS);
  const lockerId = idOrNotFound(id, "Locker");
  const { problems, add } = problemsBag();
  const holder = input.holder;
  if (holder !== "member" && holder !== "day") add("holder", "member or day");
  const customerId = optionalId(input.customerId, "customerId", add);
  const dayName = clean(input.dayName).slice(0, 200) || null;
  if (holder === "member" && !customerId) add("customerId", "The member");
  if (holder === "day" && !customerId && !dayName) add("dayName", "The day user's name, or the customer");
  if (input.untilOn && !isDay(input.untilOn)) add("untilOn", "A day as YYYY-MM-DD");
  const depositId = optionalId(input.depositId, "depositId", add);
  if (input.deposit && depositId) add("deposit", "Take a new deposit or name one, not both");
  if (input.deposit && !customerId) add("deposit", "A deposit is a customer's: choose the customer");
  const requestKey = clean(input.requestKey).slice(0, 120) || null;
  failIf(problems);
  if (input.deposit && !hasPermission(viewer.permissions, "gym.money")) throw new AuthorizationError("Taking a deposit needs the gym money permission");
  if (requestKey) {
    const [again] = await db.select({ id: gymLockerAssignments._id }).from(gymLockerAssignments).where(eq(gymLockerAssignments.requestKey, requestKey)).limit(1);
    if (again) return (await assignmentViews(eq(gymLockerAssignments._id, again.id), 1))[0]!;
  }
  const today = await shopToday();
  const untilOn = holder === "day" ? today : (input.untilOn ?? null);
  if (untilOn && untilOn < today) failIf({ untilOn: ["Today or later"] });
  let assignmentId: string;
  try {
    assignmentId = await withTransaction("gym.lockers.assign", async (tx) => {
      const [locker] = await tx.select().from(gymLockers).where(eq(gymLockers._id, lockerId)).for("update").limit(1);
      if (!locker || locker.status === "removed" || !canAccessLocation(viewer.scope, locker.locationId)) throw new NotFoundError("Locker");
      if (locker.status === "out_of_order") throw new ConflictError("This locker is out of order", { gymRefusal: "locker_out_of_order" });
      const [held] = await tx.select({ id: gymLockerAssignments._id }).from(gymLockerAssignments).where(and(eq(gymLockerAssignments.lockerId, lockerId), eq(gymLockerAssignments.status, "active"))).limit(1);
      if (held) throw lockerTaken();
      if (customerId) {
        const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
        if (!customer) throw new NotFoundError("Customer");
      }
      if (depositId) {
        const [deposit] = await tx.select({ customerId: gymDeposits.customerId, status: gymDeposits.status }).from(gymDeposits).where(eq(gymDeposits._id, depositId)).limit(1);
        if (!deposit) throw new NotFoundError("Deposit");
        if (deposit.status !== "held" || deposit.customerId !== customerId) failIf({ depositId: ["A deposit held for this customer"] });
      }
      const [row] = await tx
        .insert(gymLockerAssignments)
        .values({ lockerId, holder: holder as GymLockerHolder, customerId, dayName, startsAt: new Date(), untilOn, keyNo: textOrNull(input.keyNo, 40), code: textOrNull(input.code, 40), depositId, requestKey, createdBy: actorId(viewer) })
        .returning({ id: gymLockerAssignments._id });
      return row!.id;
    });
  } catch (error) {
    const constraint = uniqueViolationConstraint(error);
    if (constraint === "gym_locker_assignments_active_key") throw lockerTaken();
    if (constraint === "gym_locker_assignments_request_key" && requestKey) {
      const [again] = await db.select({ id: gymLockerAssignments._id }).from(gymLockerAssignments).where(eq(gymLockerAssignments.requestKey, requestKey)).limit(1);
      if (again) return (await assignmentViews(eq(gymLockerAssignments._id, again.id), 1))[0]!;
    }
    throw error;
  }
  if (input.deposit && customerId) {
    const [locker] = await db.select({ number: gymLockers.number, locationId: gymLockers.locationId }).from(gymLockers).where(eq(gymLockers._id, lockerId)).limit(1);
    try {
      const deposit = await chargeDeposit(
        { customerId, purpose: `Locker ${locker!.number}`, amount: input.deposit.amount, method: input.deposit.method, locationId: locker!.locationId, registerSessionId: input.deposit.registerSessionId ?? null, requestKey: `locker-assignment:${assignmentId}` },
        viewer,
      );
      await db.update(gymLockerAssignments).set({ depositId: deposit.id, updatedAt: new Date() }).where(eq(gymLockerAssignments._id, assignmentId));
    } catch (error) {
      // No deposit, no locker: the assignment is let go so the desk can try again.
      await db.update(gymLockerAssignments).set({ status: "released", releasedAt: new Date(), releasedBy: actorId(viewer), releaseNote: "The deposit was not taken", updatedAt: new Date() }).where(eq(gymLockerAssignments._id, assignmentId));
      throw error;
    }
  }
  return (await assignmentViews(eq(gymLockerAssignments._id, assignmentId), 1))[0]!;
}

/** A locker given back: the assignment released; its deposit refunded with it when `refundDeposit` (needs `gym.money`). */
export async function releaseLocker(assignmentId: string, input: { note?: string | null; refundDeposit?: boolean; refundMethod?: string | null }, viewer: GymViewer): Promise<LockerAssignmentView> {
  requireAny(viewer, WRITE_LOCKERS);
  const id = idOrNotFound(assignmentId, "Locker assignment");
  if (input.refundDeposit && !hasPermission(viewer.permissions, "gym.money")) throw new AuthorizationError("Refunding a deposit needs the gym money permission");
  const depositId = await withTransaction("gym.lockers.release", async (tx) => {
    const [row] = await tx
      .select({ assignment: gymLockerAssignments, locationId: gymLockers.locationId })
      .from(gymLockerAssignments)
      .innerJoin(gymLockers, eq(gymLockers._id, gymLockerAssignments.lockerId))
      .where(eq(gymLockerAssignments._id, id))
      .for("update", { of: gymLockerAssignments })
      .limit(1);
    if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Locker assignment");
    if (row.assignment.status !== "active") throw new ConflictError("This locker was already released", { gymRefusal: "locker_released" });
    await tx.update(gymLockerAssignments).set({ status: "released", releasedAt: new Date(), releasedBy: actorId(viewer), releaseNote: textOrNull(input.note, 300), updatedAt: new Date() }).where(eq(gymLockerAssignments._id, id));
    return row.assignment.depositId ?? null;
  });
  if (input.refundDeposit && depositId) {
    const [deposit] = await db.select({ status: gymDeposits.status }).from(gymDeposits).where(eq(gymDeposits._id, depositId)).limit(1);
    if (deposit?.status === "held") await refundDeposit(depositId, { method: input.refundMethod ?? null, note: "Locker given back" }, viewer);
  }
  return (await assignmentViews(eq(gymLockerAssignments._id, id), 1))[0]!;
}

/** Assignments, newest first: a locker's history, a customer's lockers, or the active ones. A short list (≤ 200). */
export async function listLockerAssignments(query: { lockerId?: string; customerId?: string; status?: "active" | "released"; locationId?: string }, viewer: GymViewer): Promise<LockerAssignmentView[]> {
  requireAny(viewer, READ_ACCESS);
  const where: SQL[] = [];
  const scope = lockerScope(viewer);
  if (scope) where.push(scope);
  if (query.lockerId) where.push(eq(gymLockerAssignments.lockerId, idOrNotFound(query.lockerId, "Locker")));
  if (query.customerId) where.push(eq(gymLockerAssignments.customerId, idOrNotFound(query.customerId, "Customer")));
  if (query.status) where.push(eq(gymLockerAssignments.status, query.status));
  if (query.locationId) where.push(eq(gymLockers.locationId, idOrNotFound(query.locationId, "Branch")));
  return assignmentViews(where.length ? and(...where)! : sql`true`, 200);
}
