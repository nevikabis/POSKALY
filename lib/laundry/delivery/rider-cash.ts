import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { newId } from "@/lib/ids";
import { laundryRiderCash, laundryRiders, registers, registerSessions, sales } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { postRegisterCashEventSafely } from "../../accounting/post-events";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { quantizeToCurrency } from "../../intl/money";
import { appendCashEvent } from "../../pos/register-session-record";
import { recordCustomerReceipt } from "../../receivables/customer-receipts";
import { readCustomerReceiptByRequestKey } from "../../receivables/receipt-records";
import type { JobActor } from "../../service-jobs/job-actor";
import { clean, idOrNotFound, mayDo, moneyOrNull, textOrNull } from "../laundry-access";
import { readLaundrySettings } from "../laundry-settings";
import { handInProblems, riderCashHolding, riderCashWarnings, type RiderCashHolding, type RiderCashWarning } from "./delivery-rules";
import { RIDER_CASH_EVENT } from "./rider-cash-postings";
import { readRiderRow, riderOfStaff, riderViews } from "./riders";

/**
 * BT Wave 3 Lane L3 (D-787, 11-laundry.md "Pickup ও delivery"): cash on delivery and the cash a rider holds.
 *
 * - Collected: a cash-on-delivery drop-off of the whole job is the job's hand over (its one sale, on credit as every hand over
 *   is); the rider then takes the sale's balance in cash: a customer receipt on that sale (`laundry-cod:<errand>`, so a retry
 *   records it once) and the job is collected. The rider's ledger (`laundry_rider_cash`, append-only) gets one `collected` row
 *   per errand, written in the run's finishing transaction; its journal (Dr cash in transit / Cr the branch's cash: the
 *   receipt booked the cash at the branch, but it is in the rider's pocket) posts after the commit through the accounting job
 *   (`laundry_rider_cash`, with the reconcile's scan as the recovery).
 * - Handed in: a cashier (`pos.cash_in_out`, at the drawer's branch) takes the rider's cash into an open register session:
 *   the drawer's `in` event (counted in the session's expected cash) and a `handed_in` row in one transaction, at most what
 *   the rider holds (the rider's row is raised first, so two hand-ins at once serialize); the drawer event posts after the
 *   commit as the till's cash movements do (Dr the branch's cash / Cr cash in transit), netting the collection.
 * - Report: what each rider holds, how old the oldest cash is (hand-ins pay off the oldest first) and the shop's warning
 *   (Settings → Laundry: past an amount, or held too many hours).
 */

const handInRequestId = (id: string) => `laundry-rider-cash_${id}`;

export interface RiderCashEntryView {
  id: string;
  kind: "collected" | "handed_in";
  amount: string;
  errandId: string | null;
  saleId: string | null;
  receiptId: string | null;
  registerSessionId: string | null;
  note: string | null;
  at: Date;
}

export interface RiderCashView {
  riderId: string;
  riderName: string;
  locationId: string | null;
  held: string;
  collected: string;
  handedIn: string;
  oldestAt: Date | null;
  ageHours: number;
  warnings: RiderCashWarning[];
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const money4 = (value: number) => round4(value).toFixed(4);

function holdingView(rider: { id: string; name: string; locationId: string | null }, holding: RiderCashHolding, warnings: RiderCashWarning[]): RiderCashView {
  return {
    riderId: rider.id,
    riderName: rider.name,
    locationId: rider.locationId,
    held: money4(holding.held),
    collected: money4(holding.collected),
    handedIn: money4(holding.handedIn),
    oldestAt: holding.oldestAt,
    ageHours: holding.ageHours,
    warnings,
  };
}

async function entriesOf(riderIds: readonly string[], executor: Executor) {
  if (riderIds.length === 0) return [];
  return executor.select().from(laundryRiderCash).where(inArray(laundryRiderCash.riderId, [...riderIds])).orderBy(asc(laundryRiderCash.at));
}

/** What one rider holds now (for the run list and a hand-in). */
export async function riderHolding(riderId: string, executor: Executor = getDb(), now: Date = new Date()): Promise<RiderCashHolding> {
  const rows = await entriesOf([riderId], executor);
  return riderCashHolding(rows.map((row) => ({ kind: row.kind, amount: Number(row.amount), at: row.at })), now);
}

// ── Collected at the door ───────────────────────────────────────────────────────

/**
 * The balance of the job's hand over sale, taken in cash by the rider: a customer receipt on the sale (once per errand), in the
 * rider's name. The rider needs no receipts right of their own: the run is theirs (`assertMayRide`), so the receipt is taken
 * as the run's. Answers the amount taken (0: nothing was owed).
 */
export async function takeCodReceipt(input: { errandId: string; saleId: string; customerId: string; locationId: string }, actor: JobActor): Promise<{ receiptId: string | null; amount: number }> {
  const [sale] = await getDb().select({ due: sales.due, number: sales.number }).from(sales).where(eq(sales._id, input.saleId)).limit(1);
  if (!sale) throw new NotFoundError("Sale");
  const requestKey = `laundry-cod:${input.errandId}`;
  const due = Number(sale.due);
  // A retry after the receipt: the sale owes nothing more, and the receipt is found by its key.
  if (!(due > 0)) {
    const earlier = await readCustomerReceiptByRequestKey(requestKey);
    return earlier ? { receiptId: String(earlier._id), amount: Number(earlier.amount) } : { receiptId: null, amount: 0 };
  }
  const receipt = await recordCustomerReceipt(
    { customerId: input.customerId, locationId: input.locationId, method: "cash", amount: due, allocations: [{ saleId: input.saleId, amount: due }], note: `Cash on delivery, sale ${sale.number}`, requestKey },
    { userId: actor.operator.id, name: actor.operator.name, scope: actor.scope, permissions: [...actor.operator.permissions, "sales.receipt"], audit: actor.audit },
  );
  return { receiptId: receipt.id, amount: receipt.amount };
}

/** The `collected` row of a run, in its finishing transaction (once per errand), and its posting queued with it. */
export async function recordCollected(tx: Tx, input: { riderId: string; locationId: string; errandId: string; saleId: string | null; receiptId: string | null; amount: number; by: string; now: Date }): Promise<string | null> {
  if (!(input.amount > 0)) return null;
  const [row] = await tx
    .insert(laundryRiderCash)
    .values({ riderId: input.riderId, locationId: input.locationId, kind: "collected", amount: round4(input.amount), errandId: input.errandId, saleId: input.saleId, receiptId: input.receiptId, by: input.by, at: input.now })
    .onConflictDoNothing()
    .returning({ id: laundryRiderCash._id });
  if (!row) return null;
  await enqueueAccountingPost(tx, RIDER_CASH_EVENT, row.id);
  return row.id;
}

// ── Handed in at a register ─────────────────────────────────────────────────────

export interface HandInInput {
  riderId: string;
  registerSessionId: string;
  amount: number | string;
  note?: string | null;
  requestKey: string;
}

export interface HandInResult {
  entry: RiderCashEntryView;
  rider: RiderCashView;
  replayed: boolean;
}

function entryView(row: typeof laundryRiderCash.$inferSelect): RiderCashEntryView {
  return {
    id: row._id,
    kind: row.kind,
    amount: money4(Number(row.amount)),
    errandId: row.errandId ?? null,
    saleId: row.saleId ?? null,
    receiptId: row.receiptId ?? null,
    registerSessionId: row.registerSessionId ?? null,
    note: row.note ?? null,
    at: row.at,
  };
}

export async function handInRiderCash(input: HandInInput, actor: JobActor, now: Date = new Date()): Promise<HandInResult> {
  if (!mayDo(actor, "pos.cash_in_out")) throw new AuthorizationError("Taking a rider's cash into a drawer needs access to cash in and out");
  const requestKey = clean(input.requestKey).slice(0, 180);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  const amount = moneyOrNull(input.amount);
  if (amount === null || amount <= 0) throw new ValidationError({ amount: ["An amount more than 0"] });
  const riderId = idOrNotFound(input.riderId, "Rider");
  const sessionId = idOrNotFound(input.registerSessionId, "Register session");
  const db = getDb();
  const [earlier] = await db.select().from(laundryRiderCash).where(and(eq(laundryRiderCash.by, actor.operator.id), eq(laundryRiderCash.requestKey, requestKey))).limit(1);
  if (earlier) return { entry: entryView(earlier), rider: await riderCashOf(earlier.riderId, actor, now), replayed: true };

  const written = await withTransaction("laundry.rider_cash.hand_in", async (tx) => {
    // The guard: the rider's row raised first, so a second hand-in at once waits here and runs again on a fresh snapshot.
    const [raised] = await tx.update(laundryRiders).set({ updatedAt: now }).where(eq(laundryRiders._id, riderId)).returning();
    if (!raised) throw new NotFoundError("Rider");
    const rider = await readRiderRow(riderId, actor, tx);
    const [session] = await tx.select().from(registerSessions).where(eq(registerSessions._id, sessionId)).limit(1);
    if (!session || !canAccessLocation(actor.scope, session.locationId)) throw new NotFoundError("Register session");
    if (session.status !== "open") throw new ConflictError("This drawer is closed: choose an open drawer");
    if (rider.locationId && rider.locationId !== session.locationId) throw new ValidationError({ registerSessionId: ["A drawer at the rider's branch"] });
    const holding = await riderHolding(riderId, tx, now);
    const problems = handInProblems(quantizeToCurrency(amount, session.currency), holding.held);
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    const [names] = await riderViews([rider], tx);
    const entryId = newId();
    const cashRequestId = handInRequestId(entryId);
    const [row] = await tx
      .insert(laundryRiderCash)
      .values({
        _id: entryId,
        riderId,
        locationId: session.locationId,
        kind: "handed_in",
        amount: round4(quantizeToCurrency(amount, session.currency)),
        registerSessionId: session._id,
        cashRequestId,
        note: textOrNull(input.note, 300),
        by: actor.operator.id,
        at: now,
        requestKey,
        // A hand-in's journal is the drawer event's: nothing of its own to post.
        postedAt: now,
      })
      .returning();
    const outcome = await appendCashEvent(tx, session._id, {
      kind: "in",
      amount: quantizeToCurrency(amount, session.currency),
      reason: `Rider cash: ${names?.name ?? "rider"}${input.note ? ` (${clean(input.note).slice(0, 200)})` : ""}`.slice(0, 300),
      by: actor.operator.id,
      at: now,
      requestId: cashRequestId,
    });
    if (outcome === "closed") throw new ConflictError("This drawer was closed meanwhile: choose an open drawer and try again");
    await audit(actor.audit, { action: "CREATE", resource: "laundryRiderCash", resourceId: row!._id, resourceName: names?.name ?? "Rider cash", changes: { after: { kind: "handed_in", amount: row!.amount, registerSessionId: session._id } } }, { tx });
    return { id: row!._id, sessionId: session._id, cashRequestId };
  });
  // As the till's cash in: the drawer event posts after the commit (Dr the branch's cash / Cr cash in transit).
  await postRegisterCashEventSafely(written.sessionId, written.cashRequestId);
  const [row] = await db.select().from(laundryRiderCash).where(eq(laundryRiderCash._id, written.id)).limit(1);
  return { entry: entryView(row!), rider: await riderCashOf(riderId, actor, now), replayed: false };
}

// ── Reads ───────────────────────────────────────────────────────────────────────

/** One rider's holding (the dispatcher, a cashier, or the rider themselves). */
export async function riderCashOf(riderId: string, actor: JobActor, now: Date = new Date()): Promise<RiderCashView> {
  const rider = await readRiderRow(idOrNotFound(riderId, "Rider"), actor);
  if (!mayDo(actor, "jobs.update") && !mayDo(actor, "pos.cash_in_out")) {
    const mine = await riderOfStaff(actor.operator.id);
    if (!mine || mine._id !== rider._id) throw new AuthorizationError("A rider sees their own cash");
  }
  const [view] = await riderViews([rider]);
  const holding = await riderHolding(rider._id, getDb(), now);
  return holdingView({ id: rider._id, name: view?.name ?? "", locationId: rider.locationId ?? null }, holding, riderCashWarnings(holding, await readLaundrySettings()));
}

export interface RiderCashReport {
  riders: RiderCashView[];
  /** Everything riders hold. */
  held: string;
  warned: number;
}

/** Cash with each rider and its age (`jobs.update` or `pos.cash_in_out`); riders holding nothing are left out unless asked. */
export async function riderCashReport(query: { locationId?: string | null; includeEmpty?: boolean }, actor: JobActor, now: Date = new Date()): Promise<RiderCashReport> {
  if (!mayDo(actor, "jobs.update") && !mayDo(actor, "pos.cash_in_out")) throw new AuthorizationError("The riders' cash needs access to update jobs or to cash in and out");
  const db = getDb();
  const locationId = query.locationId ? idOrNotFound(query.locationId, "Branch") : null;
  const riderRows = (await db.select().from(laundryRiders)).filter((row) => (!locationId || row.locationId === locationId || row.locationId === null) && (row.locationId === null || canAccessLocation(actor.scope, row.locationId)));
  const views = await riderViews(riderRows);
  const entries = await entriesOf(riderRows.map((row) => row._id), db);
  const settings = await readLaundrySettings();
  const riders = riderRows
    .map((row) => {
      const holding = riderCashHolding(
        entries.filter((entry) => entry.riderId === row._id && (!locationId || entry.locationId === locationId)).map((entry) => ({ kind: entry.kind, amount: Number(entry.amount), at: entry.at })),
        now,
      );
      const view = views.find((candidate) => candidate.id === row._id);
      return holdingView({ id: row._id, name: view?.name ?? "", locationId: row.locationId ?? null }, holding, riderCashWarnings(holding, settings));
    })
    .filter((rider) => query.includeEmpty || Number(rider.held) > 0 || rider.warnings.length > 0)
    .sort((a, b) => b.ageHours - a.ageHours || Number(b.held) - Number(a.held));
  return { riders, held: money4(riders.reduce((sum, rider) => sum + Number(rider.held), 0)), warned: riders.filter((rider) => rider.warnings.length > 0).length };
}

export interface DrawerChoice {
  id: string;
  number: string;
  registerId: string;
  registerName: string;
  locationId: string;
  openedAt: Date;
}

/** The open register sessions at the person's branches, a rider's cash can go into (`pos.cash_in_out`). */
export async function openDrawers(actor: JobActor): Promise<DrawerChoice[]> {
  if (!mayDo(actor, "pos.cash_in_out")) throw new AuthorizationError("Taking a rider's cash into a drawer needs access to cash in and out");
  const rows = await getDb()
    .select({ id: registerSessions._id, number: registerSessions.number, registerId: registerSessions.registerId, registerName: registers.name, locationId: registerSessions.locationId, openedAt: registerSessions.openedAt })
    .from(registerSessions)
    .innerJoin(registers, eq(registers._id, registerSessions.registerId))
    .where(eq(registerSessions.status, "open"))
    .orderBy(asc(registers.name))
    .limit(200);
  return rows.filter((row) => canAccessLocation(actor.scope, row.locationId)).map((row) => ({ ...row, registerName: row.registerName ?? "" }));
}

/** A rider's ledger, newest first. */
export async function riderCashEntries(riderId: string, actor: JobActor, limit = 100): Promise<RiderCashEntryView[]> {
  await riderCashOf(riderId, actor);
  const rows = await getDb().select().from(laundryRiderCash).where(eq(laundryRiderCash.riderId, riderId)).orderBy(asc(laundryRiderCash.at));
  return rows.reverse().slice(0, Math.min(Math.max(limit, 1), 200)).map(entryView);
}
