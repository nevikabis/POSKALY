import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelDeposits, hotelFolios, hotelReservations, type HotelDepositRow, type HotelDepositStatus, type HotelFolioRow } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, idOrNotFound, isId, moneyOk, requireCurrencyAmounts, round4, textOrNull, type HotelViewer } from "../hotel-access";
import { foliosOfReservation, guestFolioIn, inScope, insertFolioLine, lockFolio, bumpFolio, openBillOf, prepareFolioNumber, requireOpenFolio } from "../folio/folio-store";
import { depositStatusAfter, heldOfDeposit } from "./deposit-rules";
import { addHotelMoneyEvent, isDeskTender } from "./hotel-money-postings";
import { deskDrawerIn, deskDrawerProblems, withoutDrawerNote, type DeskDrawerInput } from "./desk-drawer";

export { depositStatusAfter, heldOfDeposit };

/**
 * BT H2 Hotel (D-784): a guest's security deposit, taken at check-in (or while the guest stays) by a tender of the till's kinds
 * (cash, card, bank, bKash, Nagad, other; never store credit, a gift card, points or credit). It is the guest's money held on
 * the guest ledger (`deposit_charge`: Dr the tender / Cr guest_deposit_liability), never revenue, and sits on the booking's
 * guest folio:
 *
 *   used       at the folio's settlement it pays the folio (`applied_amount`: the same account, no journal of its own);
 *   kept       for damages, with a reason: a `damage` charge of that amount on the folio (billed by its final sale, paid by
 *              the deposit), the deposit's `kept_amount`;
 *   refunded   what is left, by the tender it was taken by unless told (`deposit_refund`: Dr the guest ledger / Cr the tender).
 *
 * Once per key: a retry with the same `requestKey` answers the deposit already taken. `hotel.deposits` writes; another branch's
 * deposit is 404.
 *
 * HC lane B (D-811, HC-03): the money goes into the desk's drawer (desk-drawer.ts): a deposit and a refund name the register
 * session open at the desk's device (open, the branch's, this desk's: else 409), or move without one only under
 * `hotel.cash_without_drawer` with a reason. Cash counts in the drawer's expected cash, card and wallets in their tender totals
 * (pos/register-session.ts); a deposit applied to the folio at settlement moves no money and never enters a drawer again.
 */

export interface DepositView {
  id: string;
  reservationId: string;
  reservationNumber: string | null;
  folioId: string;
  folioNumber: string | null;
  locationId: string;
  customerId: string | null;
  amount: number;
  method: string;
  reference: string | null;
  appliedAmount: number;
  keptAmount: number;
  refundedAmount: number;
  heldAmount: number;
  status: HotelDepositStatus;
  settledAt: string | null;
  createdAt: string;
}

async function viewsOf(rows: readonly HotelDepositRow[]): Promise<DepositView[]> {
  const reservationIds = [...new Set(rows.map((row) => row.reservationId))];
  const folioIds = [...new Set(rows.map((row) => row.folioId))];
  const numbers = new Map((reservationIds.length ? await db.select({ id: hotelReservations._id, number: hotelReservations.number }).from(hotelReservations).where(inArray(hotelReservations._id, reservationIds)) : []).map((row) => [row.id, row.number]));
  const folios = new Map((folioIds.length ? await db.select({ id: hotelFolios._id, number: hotelFolios.number }).from(hotelFolios).where(inArray(hotelFolios._id, folioIds)) : []).map((row) => [row.id, row.number]));
  return rows.map((row) => ({
    id: row._id,
    reservationId: row.reservationId,
    reservationNumber: numbers.get(row.reservationId) ?? null,
    folioId: row.folioId,
    folioNumber: folios.get(row.folioId) ?? null,
    locationId: row.locationId,
    customerId: row.customerId ?? null,
    amount: row.amount,
    method: row.method,
    reference: row.reference ?? null,
    appliedAmount: row.appliedAmount,
    keptAmount: row.keptAmount,
    refundedAmount: row.refundedAmount,
    heldAmount: heldOfDeposit(row),
    status: row.status,
    settledAt: row.settledAt ? row.settledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export interface TakeDepositInput extends DeskDrawerInput {
  reservationId: string;
  amount: number;
  method: string;
  reference?: string | null;
  requestKey?: string | null;
  /** POS-148: the stay's bill it goes on (a room's own); absent: the guest's. */
  folioId?: string | null;
}

async function depositByKey(executor: Tx | typeof db, key: string): Promise<string | null> {
  const [row] = await executor.select({ id: hotelDeposits._id }).from(hotelDeposits).where(eq(hotelDeposits.requestKey, key)).limit(1);
  return row?.id ?? null;
}

/** Takes a deposit on the booking's guest folio. A retry with its key answers the deposit already taken. */
export async function takeDeposit(input: TakeDepositInput, actor: HotelActor): Promise<DepositView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.deposits);
  const problems: Record<string, string[]> = {};
  if (!isId(input.reservationId)) problems.reservationId = ["Pick the booking"];
  if (!moneyOk(input.amount) || input.amount <= 0) problems.amount = ["An amount above 0"];
  if (input.folioId !== undefined && input.folioId !== null && !isId(input.folioId)) problems.folioId = ["Pick the bill"];
  if (!isDeskTender(input.method)) problems.method = ["A way to pay: cash, card, bank, bKash, Nagad or other"];
  if (clean(input.reference).length > 120) problems.reference = ["At most 120 characters"];
  Object.assign(problems, deskDrawerProblems(input));
  const requestKey = textOrNull(input.requestKey);
  if (requestKey && !/^[A-Za-z0-9_:-]{8,200}$/.test(requestKey)) problems.requestKey = ["Not a request key"];
  if (Object.keys(problems).length) throw new ValidationError(problems);
  if (requestKey) {
    const made = await depositByKey(db, requestKey);
    if (made) return readDeposit(made, viewer);
  }
  await requireCurrencyAmounts({ amount: input.amount });
  await prepareFolioNumber();
  try {
    const id = await withTransaction("hotel.deposit.take", async (tx) => {
      if (requestKey) {
        const again = await depositByKey(tx, requestKey);
        if (again) return again;
      }
      const [reservation] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, input.reservationId.toLowerCase())).limit(1).for("update");
      if (!reservation || !canAccessLocation(viewer.scope, reservation.locationId)) throw new NotFoundError("Booking not found");
      if (reservation.status !== "confirmed" && reservation.status !== "in_house") throw new ConflictError("A deposit is taken for a confirmed or in-house booking");
      const folios = await foliosOfReservation(tx, reservation._id);
      let folio: HotelFolioRow;
      if (input.folioId) {
        // POS-148: the bill the desk has open, in the house only (a booking cancelled before gives back what its guest folio holds).
        const named = folios.find((row) => row._id === input.folioId!.toLowerCase());
        if (!named) throw new NotFoundError("Folio not found");
        if (named.kind !== "guest" && reservation.status !== "in_house") throw new ConflictError("A deposit before the check-in goes on the guest's bill");
        folio = named;
      } else {
        folio = (await openBillOf(tx, reservation, folios)) ?? (await guestFolioIn(tx, reservation, actorIdOf(viewer)));
        if (folio.status === "closed" && folios.some((row) => row.kind === "room" && row.status === "open")) throw new ConflictError(`Folio ${folio.number} is closed: open the room's own bill and take the deposit there`);
      }
      requireOpenFolio(folio);
      // HC lane B (D-811, HC-03): a desk's deposit names its drawer (or the key and a reason); the route always passes the desk's word.
      const drawer = await deskDrawerIn(tx, input, { locationId: reservation.locationId, viewer });
      const amount = round4(input.amount);
      const [row] = await tx
        .insert(hotelDeposits)
        .values({
          reservationId: reservation._id,
          folioId: folio._id,
          locationId: reservation.locationId,
          customerId: folio.payerCustomerId ?? null,
          amount,
          method: input.method,
          reference: textOrNull(input.reference),
          requestKey,
          registerSessionId: drawer.registerSessionId,
          createdBy: actorIdOf(viewer),
        })
        .returning({ id: hotelDeposits._id });
      await addHotelMoneyEvent(tx, {
        kind: "deposit_charge",
        folioId: folio._id,
        depositId: row!.id,
        amount,
        method: input.method,
        reference: input.reference ?? null,
        locationId: reservation.locationId,
        customerId: folio.payerCustomerId ?? null,
        registerSessionId: drawer.registerSessionId,
        note: withoutDrawerNote(drawer),
        actorId: actorIdOf(viewer),
      });
      // HC lane B (D-811, HC-05): the folio's money changed, so a bill previewed before it is stale.
      await tx.update(hotelFolios).set({ version: sql`${hotelFolios.version} + 1`, updatedAt: new Date() }).where(eq(hotelFolios._id, folio._id));
      await audit(actor.audit, { action: "CREATE", resource: "hotelDeposit", resourceId: row!.id, resourceName: reservation.number, changes: { after: { amount, method: input.method, folio: folio.number } }, metadata: { registerSessionId: drawer.registerSessionId, ...(drawer.withoutDrawer ? { withoutDrawer: drawer.withoutDrawer } : {}) } }, { tx });
      return row!.id;
    });
    return readDeposit(id, viewer);
  } catch (error) {
    if (requestKey && uniqueViolationConstraint(error) === "hotel_deposits_request_key") {
      const made = await depositByKey(db, requestKey);
      if (made) return readDeposit(made, viewer);
    }
    throw error;
  }
}

async function lockDeposit(tx: Tx, id: string, viewer: HotelViewer): Promise<HotelDepositRow> {
  const [row] = await tx.select().from(hotelDeposits).where(eq(hotelDeposits._id, idOrNotFound(id, "Deposit not found"))).limit(1).for("update");
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Deposit not found");
  if (row.status !== "held") throw new ConflictError("This deposit is settled");
  return row;
}

/** Gives back what is held, or part of it (`amount` absent: all of it), by the tender it was taken by unless told. */
export async function refundDeposit(id: string, input: { amount?: number | null; method?: string | null; reference?: string | null } & DeskDrawerInput, actor: HotelActor): Promise<DepositView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.deposits);
  const drawerIssues = deskDrawerProblems(input);
  if (Object.keys(drawerIssues).length) throw new ValidationError(drawerIssues);
  if (input.method !== undefined && input.method !== null && !isDeskTender(input.method)) throw new ValidationError({ method: ["A way to refund: cash, card, bank, bKash, Nagad or other"] });
  if (input.amount !== undefined && input.amount !== null && (!moneyOk(input.amount) || input.amount <= 0)) throw new ValidationError({ amount: ["An amount above 0"] });
  await requireCurrencyAmounts({ amount: input.amount });
  const depositId = await withTransaction("hotel.deposit.refund", async (tx) => {
    const row = await lockDeposit(tx, id, actor.viewer);
    const held = heldOfDeposit(row);
    const amount = round4(input.amount ?? held);
    if (amount > held + 0.00005) throw new ValidationError({ amount: [`At most ${held}`] });
    // HC lane B (D-811, HC-03): the cash goes out of the desk's drawer (or under the key, with a reason).
    const drawer = await deskDrawerIn(tx, input, { locationId: row.locationId, viewer: actor.viewer });
    await refundDepositIn(tx, row, amount, { method: input.method ?? row.method, reference: input.reference ?? null, registerSessionId: drawer.registerSessionId, note: withoutDrawerNote(drawer), actorId: actorIdOf(actor.viewer) });
    await audit(actor.audit, { action: "UPDATE", resource: "hotelDeposit", resourceId: row._id, metadata: { event: "refund", amount, method: input.method ?? row.method, registerSessionId: drawer.registerSessionId, ...(drawer.withoutDrawer ? { withoutDrawer: drawer.withoutDrawer } : {}) } }, { tx });
    return row._id;
  });
  return readDeposit(depositId, actor.viewer);
}

/** A refund of a held deposit inside the caller's transaction (the settlement's too). Internal. */
export async function refundDepositIn(tx: Tx, row: HotelDepositRow, amount: number, options: { method: string; reference?: string | null; registerSessionId?: string | null; note?: string | null; actorId: string | null }): Promise<void> {
  if (!(amount > 0)) return;
  const next = { ...row, refundedAmount: round4(row.refundedAmount + amount) };
  const after = depositStatusAfter(next);
  await addHotelMoneyEvent(tx, {
    kind: "deposit_refund",
    folioId: row.folioId,
    depositId: row._id,
    amount,
    method: options.method,
    reference: options.reference ?? null,
    locationId: row.locationId,
    customerId: row.customerId ?? null,
    registerSessionId: options.registerSessionId ? options.registerSessionId.toLowerCase() : null,
    note: options.note ?? null,
    actorId: options.actorId,
  });
  await tx.update(hotelDeposits).set({ refundedAmount: next.refundedAmount, status: after.status, settledAt: after.settled ? new Date() : null, updatedAt: new Date() }).where(eq(hotelDeposits._id, row._id));
  // HC lane B (D-811, HC-05): the folio's money changed, so a bill previewed before it is stale.
  await tx.update(hotelFolios).set({ version: sql`${hotelFolios.version} + 1`, updatedAt: new Date() }).where(eq(hotelFolios._id, row.folioId));
}

/**
 * Keeps part of a held deposit for damages, with a reason: a `damage` charge of that amount on the deposit's folio (billed by
 * its final sale, paid by the deposit at settlement). The folio must still be open.
 */
export async function keepDeposit(id: string, input: { amount: number; reason: string }, actor: HotelActor): Promise<DepositView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.deposits);
  const reason = clean(input.reason);
  const problems: Record<string, string[]> = {};
  if (!moneyOk(input.amount) || input.amount <= 0) problems.amount = ["An amount above 0"];
  if (!reason) problems.reason = ["Say what the deposit is kept for"];
  else if (reason.length > 300) problems.reason = ["At most 300 characters"];
  if (Object.keys(problems).length) throw new ValidationError(problems);
  await requireCurrencyAmounts({ amount: input.amount });
  const depositId = await withTransaction("hotel.deposit.keep", async (tx) => {
    const row = await lockDeposit(tx, id, actor.viewer);
    const held = heldOfDeposit(row);
    const amount = round4(input.amount);
    if (amount > held + 0.00005) throw new ValidationError({ amount: [`At most ${held}`] });
    const folio = await lockFolio(tx, row.folioId, actor.viewer);
    requireOpenFolio(folio);
    await insertFolioLine(tx, { folioId: folio._id, reservationId: row.reservationId, kind: "damage", description: `Damages: ${reason}`.slice(0, 200), quantity: 1, unitPrice: amount, amount, reason, postedBy: actorIdOf(actor.viewer) });
    await bumpFolio(tx, folio);
    await tx.update(hotelDeposits).set({ keptAmount: round4(row.keptAmount + amount), updatedAt: new Date() }).where(eq(hotelDeposits._id, row._id));
    await audit(actor.audit, { action: "UPDATE", resource: "hotelDeposit", resourceId: row._id, metadata: { event: "kept", amount, reason, folio: folio.number } }, { tx });
    return row._id;
  });
  return readDeposit(depositId, actor.viewer);
}

export async function readDeposit(id: string, viewer: HotelViewer): Promise<DepositView> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const [row] = await db.select().from(hotelDeposits).where(eq(hotelDeposits._id, idOrNotFound(id, "Deposit not found"))).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Deposit not found");
  return (await viewsOf([row]))[0]!;
}

/** Deposits (held unless a status is asked), newest first, at most 200, with what is held in all. */
export async function findDeposits(query: { locationId?: string; status?: HotelDepositStatus | "all"; reservationId?: string }, viewer: HotelViewer): Promise<{ deposits: DepositView[]; heldTotal: number }> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const conditions: SQL[] = [];
  const scope = inScope(viewer.scope, hotelDeposits.locationId);
  if (scope) conditions.push(scope);
  if (query.locationId && isId(query.locationId)) conditions.push(eq(hotelDeposits.locationId, query.locationId.toLowerCase()));
  if (query.reservationId && isId(query.reservationId)) conditions.push(eq(hotelDeposits.reservationId, query.reservationId.toLowerCase()));
  const status = query.status ?? (query.reservationId ? "all" : "held");
  if (status !== "all") conditions.push(eq(hotelDeposits.status, status));
  const rows = await db.select().from(hotelDeposits).where(conditions.length ? and(...conditions) : undefined).orderBy(desc(hotelDeposits.createdAt)).limit(200);
  const deposits = await viewsOf(rows);
  return { deposits, heldTotal: round4(deposits.reduce((sum, deposit) => sum + deposit.heldAmount, 0)) };
}
