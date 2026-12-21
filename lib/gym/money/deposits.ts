import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymDeposits, gymMoneyEvents, memberships, type GymDepositStatus } from "@/lib/pg/schema";
import { normalizeTenderSettings, TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { tendersOfCurrency } from "@/lib/payments/shop-tenders";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError, ValidationError } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, numberIn, optionalId, problemsBag, READ_GYM, requireAny, requireBranch, round4, textOrNull, WRITE_MONEY, type GymViewer } from "../gym-access";
import { addGymMoneyEvent } from "./gym-money-postings";

/**
 * BT G Gym & Club (D-779, 09 row 3): a member's security deposit (a locker, an access card, a club's joining bond). Taken by a
 * tender (cash, card, mobile money, …) at a branch: a liability, never revenue (gym-money-postings.ts). Refunded in part or
 * whole by the way it was taken unless the desk says otherwise; kept (forfeited) in part or whole when the card is lost or the
 * bond is forfeited. Fully refunded: `refunded`; fully kept: `forfeited`; part of each: `settled`. Every move is one
 * `gym_money_events` row posted after commit. A retry of a charge with its key answers the deposit taken. Another branch's
 * deposit is not seen (404).
 */

export interface DepositView {
  id: string;
  customer: { id: string; name: string };
  membershipId: string | null;
  planName: string | null;
  purpose: string;
  locationId: string;
  amount: number;
  method: string;
  refundedAmount: number;
  forfeitedAmount: number;
  heldAmount: number;
  status: GymDepositStatus;
  settledAt: string | null;
  createdAt: string;
}

const isTender = (method: unknown): method is string =>
  typeof method === "string" && (TENDER_KINDS as readonly string[]).includes(method) && !["store_credit", "gift_card", "trade_in", "credit", "installment", "loyalty", "paymate", "foreign_cash"].includes(method);

/** Gym & Club fixes (B11): the shop's switched-on money tenders, in its Payments order, that work in its currency (Cash first when on). */
export function payWaysOf(enabled: readonly string[], currency: string | null | undefined): string[] {
  return tendersOfCurrency(enabled.filter((method) => isTender(method) && method !== "room_charge" && method !== "catering_advance"), currency);
}

export async function depositPayWays(viewer: GymViewer): Promise<string[]> {
  requireAny(viewer, READ_GYM);
  const settings = await getSettingsLean();
  return payWaysOf(normalizeTenderSettings(settings.tenders).enabled, settings.general?.defaultCurrency);
}

type DepositRow = typeof gymDeposits.$inferSelect;
const heldOf = (row: DepositRow) => round4(Number(row.amount) - Number(row.refundedAmount) - Number(row.forfeitedAmount));

async function viewsOf(rows: readonly DepositRow[]): Promise<DepositView[]> {
  const customerIds = [...new Set(rows.map((row) => row.customerId))];
  const membershipIds = [...new Set(rows.map((row) => row.membershipId).filter((id): id is string => Boolean(id)))];
  const names = new Map((customerIds.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : []).map((row) => [row.id, row.name]));
  const plans = new Map((membershipIds.length ? await db.select({ id: memberships._id, planName: memberships.planName }).from(memberships).where(inArray(memberships._id, membershipIds)) : []).map((row) => [row.id, row.planName]));
  return rows.map((row) => ({
    id: row._id,
    customer: { id: row.customerId, name: names.get(row.customerId) ?? "Customer" },
    membershipId: row.membershipId ?? null,
    planName: row.membershipId ? (plans.get(row.membershipId) ?? null) : null,
    purpose: row.purpose,
    locationId: row.locationId,
    amount: Number(row.amount),
    method: row.method,
    refundedAmount: Number(row.refundedAmount),
    forfeitedAmount: Number(row.forfeitedAmount),
    heldAmount: heldOf(row),
    status: row.status,
    settledAt: row.settledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export interface ChargeDepositInput {
  customerId: string;
  membershipId?: string | null;
  purpose: string;
  amount: number | string;
  method: string;
  locationId: string;
  registerSessionId?: string | null;
  requestKey?: string | null;
}

/** Take a deposit. With `requestKey` a retry answers the deposit already taken. */
export async function chargeDeposit(input: ChargeDepositInput, viewer: GymViewer): Promise<DepositView> {
  requireAny(viewer, WRITE_MONEY);
  const { problems, add } = problemsBag();
  const customerId = optionalId(input.customerId, "customerId", add);
  if (!customerId) add("customerId", "Whose deposit");
  const membershipId = optionalId(input.membershipId, "membershipId", add);
  const locationId = optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const purpose = clean(input.purpose).slice(0, 160);
  if (!purpose) add("purpose", "What the deposit is for");
  const amount = numberIn(input.amount, "amount", { min: 0.0001, max: 1e12 }, add);
  if (amount === null) add("amount", "An amount above 0");
  if (!isTender(input.method)) add("method", "A way to pay: cash, card, mobile money, …");
  const requestKey = textOrNull(input.requestKey, 200);
  failIf(problems);
  requireBranch(viewer, locationId!);
  const id = await withTransaction("gym.deposits.charge", async (tx) => {
    if (requestKey) {
      const [again] = await tx.select({ id: gymDeposits._id }).from(gymDeposits).where(eq(gymDeposits.requestKey, requestKey)).limit(1);
      if (again) return again.id;
    }
    const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId!)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    if (membershipId) {
      const [membership] = await tx.select({ customerId: memberships.customerId }).from(memberships).where(eq(memberships._id, membershipId)).limit(1);
      if (!membership) throw new NotFoundError("Membership");
    }
    const [row] = await tx
      .insert(gymDeposits)
      .values({ customerId: customerId!, membershipId, purpose, locationId: locationId!, amount: round4(amount!), method: input.method, requestKey, createdBy: actorId(viewer) })
      .onConflictDoNothing()
      .returning({ id: gymDeposits._id });
    if (!row) {
      const [again] = await tx.select({ id: gymDeposits._id }).from(gymDeposits).where(eq(gymDeposits.requestKey, requestKey!)).limit(1);
      return again!.id;
    }
    await addGymMoneyEvent(tx, { kind: "deposit_charge", depositId: row.id, customerId: customerId!, amount: round4(amount!), method: input.method, locationId: locationId!, registerSessionId: input.registerSessionId ?? null, actorId: actorId(viewer) });
    return row.id;
  });
  return readDeposit(id, viewer);
}

async function lockedDeposit(tx: Tx, id: string, viewer: GymViewer): Promise<DepositRow> {
  const [row] = await tx.select().from(gymDeposits).where(eq(gymDeposits._id, idOrNotFound(id, "Deposit"))).for("update").limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Deposit");
  if (row.status !== "held") throw new ValidationError({ status: ["This deposit is settled"] });
  return row;
}

function statusAfter(refunded: number, forfeited: number, amount: number): { status: GymDepositStatus; settled: boolean } {
  if (round4(refunded + forfeited) < round4(amount)) return { status: "held", settled: false };
  return { status: forfeited === 0 ? "refunded" : refunded === 0 ? "forfeited" : "settled", settled: true };
}

/** Give back what is held, or part of it (`amount` absent: all of it). */
export async function refundDeposit(id: string, input: { amount?: number | string | null; method?: string | null; registerSessionId?: string | null; note?: string | null }, viewer: GymViewer): Promise<DepositView> {
  requireAny(viewer, WRITE_MONEY);
  if (input.method !== undefined && input.method !== null && !isTender(input.method)) throw new ValidationError({ method: ["A way to refund: cash, card, mobile money, …"] });
  await withTransaction("gym.deposits.refund", async (tx) => {
    const row = await lockedDeposit(tx, id, viewer);
    const held = heldOf(row);
    const { problems, add } = problemsBag();
    const asked = numberIn(input.amount, "amount", { min: 0.0001, max: held }, add);
    failIf(problems);
    const amount = round4(asked ?? held);
    const refunded = round4(Number(row.refundedAmount) + amount);
    const next = statusAfter(refunded, Number(row.forfeitedAmount), Number(row.amount));
    await addGymMoneyEvent(tx, { kind: "deposit_refund", depositId: row._id, customerId: row.customerId, amount, method: input.method ?? row.method, locationId: row.locationId, registerSessionId: input.registerSessionId ?? null, note: input.note ?? null, actorId: actorId(viewer) });
    await tx.update(gymDeposits).set({ refundedAmount: refunded, status: next.status, settledAt: next.settled ? new Date() : null, updatedAt: new Date() }).where(eq(gymDeposits._id, row._id));
  });
  return readDeposit(id, viewer);
}

/** Keep what is held, or part of it (`amount` absent: all of it). */
export async function forfeitDeposit(id: string, input: { amount?: number | string | null; note?: string | null }, viewer: GymViewer): Promise<DepositView> {
  requireAny(viewer, WRITE_MONEY);
  const note = clean(input.note).slice(0, 500);
  if (!note) throw new ValidationError({ note: ["Say why it is kept"] });
  await withTransaction("gym.deposits.forfeit", async (tx) => {
    const row = await lockedDeposit(tx, id, viewer);
    const held = heldOf(row);
    const { problems, add } = problemsBag();
    const asked = numberIn(input.amount, "amount", { min: 0.0001, max: held }, add);
    failIf(problems);
    const amount = round4(asked ?? held);
    const forfeited = round4(Number(row.forfeitedAmount) + amount);
    const next = statusAfter(Number(row.refundedAmount), forfeited, Number(row.amount));
    await addGymMoneyEvent(tx, { kind: "deposit_forfeit", depositId: row._id, customerId: row.customerId, amount, method: null, locationId: row.locationId, note, actorId: actorId(viewer) });
    await tx.update(gymDeposits).set({ forfeitedAmount: forfeited, status: next.status, settledAt: next.settled ? new Date() : null, updatedAt: new Date() }).where(eq(gymDeposits._id, row._id));
  });
  return readDeposit(id, viewer);
}

export async function readDeposit(id: string, viewer: GymViewer): Promise<DepositView> {
  requireAny(viewer, READ_GYM);
  const [row] = await db.select().from(gymDeposits).where(eq(gymDeposits._id, idOrNotFound(id, "Deposit"))).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Deposit");
  return (await viewsOf([row]))[0]!;
}

export interface DepositQuery {
  status?: GymDepositStatus | "all";
  customerId?: string;
  q?: string;
  limit?: number;
}

/** What is held (and the settled ones on request), newest first; another branch's are not listed. */
export async function findDeposits(query: DepositQuery, viewer: GymViewer): Promise<{ deposits: DepositView[]; heldTotal: number }> {
  requireAny(viewer, READ_GYM);
  const where: SQL[] = [];
  const status = query.status ?? "held";
  if (status !== "all") where.push(eq(gymDeposits.status, status));
  if (query.customerId) where.push(eq(gymDeposits.customerId, idOrNotFound(query.customerId, "Customer")));
  if (viewer.scope.locationIds !== null) where.push(viewer.scope.locationIds.length ? inArray(gymDeposits.locationId, [...viewer.scope.locationIds]) : sql`false`);
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
    where.push(or(ilike(gymDeposits.purpose, like), ilike(customers.name, like), ilike(customers.phone, like)) as SQL);
  }
  const rows = await db
    .select({ deposit: gymDeposits })
    .from(gymDeposits)
    .innerJoin(customers, eq(customers._id, gymDeposits.customerId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(gymDeposits.createdAt))
    .limit(Math.min(Math.max(query.limit ?? 200, 1), 1000));
  const deposits = await viewsOf(rows.map((row) => row.deposit));
  return { deposits, heldTotal: round4(deposits.filter((row) => row.status === "held").reduce((sum, row) => sum + row.heldAmount, 0)) };
}

/** A deposit's ledger rows (charge, refunds, forfeits), oldest first. */
export async function depositEvents(id: string, viewer: GymViewer) {
  const deposit = await readDeposit(id, viewer);
  const rows = await db.select().from(gymMoneyEvents).where(eq(gymMoneyEvents.depositId, deposit.id)).orderBy(asc(gymMoneyEvents.createdAt));
  return rows.map((row) => ({ id: row._id, kind: row.kind, amount: Number(row.amount), method: row.method ?? null, note: row.note ?? null, posted: row.postedAt !== null, at: row.createdAt.toISOString() }));
}
