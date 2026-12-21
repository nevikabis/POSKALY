import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelDeposits, hotelFolios, hotelReservations, hotelStaySettlements, type HotelStaySettlementRow } from "@/lib/pg/schema";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { canAccessLocation } from "../../access/scope";
import { audit } from "../../audit";
import { createSale } from "../../sales/create-sale";
import { folioSaleLines } from "../folio/folio-product";
import { settleFolio } from "../folio/folio-billing";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, failIf, idOrNotFound, isId, mayHotel, moneyOk, round4, type HotelKey } from "../hotel-access";
import { cancelReservation, markNoShow } from "../reservations/reservations";
import { readReservation, type ReservationView } from "../reservations/reservation-views";
import { heldOfDeposit } from "./deposits";
import { deskDrawerIn, deskDrawerProblems, withoutDrawerNote, type DeskDrawerInput } from "./desk-drawer";
import { isDeskTender } from "./hotel-money-postings";

/**
 * BT hotel test fixes (D-796), HC lane C (D-812, HC-11, Q10, Q15): a booking cancelled (or a no-show) with its advance settled.
 *
 * 1. **One transaction** cancels the booking (or marks the no-show), applies its policy (reservations/stay-policy.ts: the fee
 *    up to the advance posted on its guest folio) and writes the settlement row (`hotel_stay_settlements`): the room is free and
 *    what is owed either way is on record, whatever happens next.
 * 2. **After the commit** the settlement runs (`runSettlement`), each part on its own and once:
 *    - the advance: the guest folio is settled through the folio path (lane B's `settleFolio(folioId, {}, actor)`: the fee billed
 *      once from the advance, the rest of each deposit given back by the tender it came by, the folio closed). A failure leaves
 *      it `failed` with the reason on the "refund pending" list: retried as it was, or recorded as given back by hand (the way and
 *      the reference, e.g. a Nagad merchant-portal refund) through the same path. A folio found closed is done (never twice).
 *    - the fee above the advance (`dueAmount`): one credit sale to the payer customer (`createSale` `onCredit`, within their
 *      credit limit and hold; the key `hotel_stay_fee_<id>` makes a retry the same sale). No payer, or the credit refused: it
 *      waits "to collect" (`review`) until staff take the payment (a paid sale, `hotel_stay_fee_paid_<id>`), bill it to a
 *      customer they pick, or waive it with a reason.
 *
 * Retry, by hand, collect and waive need `hotel.folio`; each is in the activity log (hotelStaySettlement). The night audit's
 * no-show writes the row; its money waits on the list for the desk (the audit has no till actor).
 */

export interface CancelWithAdvanceInput extends DeskDrawerInput {
  reason: string;
  version?: number;
  /** The desk's own fee (`hotel.folio`); none: the booking's policy says. */
  fee?: number | null;
}

/** The advance still held on a booking's open guest folio (0 when there is none). */
export async function heldAdvanceOf(reservationId: string): Promise<{ folioId: string | null; held: number }> {
  const [folio] = await db
    .select({ id: hotelFolios._id })
    .from(hotelFolios)
    .where(and(eq(hotelFolios.reservationId, reservationId), eq(hotelFolios.kind, "guest"), eq(hotelFolios.status, "open")))
    .limit(1);
  if (!folio) return { folioId: null, held: 0 };
  const deposits = await db.select().from(hotelDeposits).where(and(eq(hotelDeposits.folioId, folio.id), eq(hotelDeposits.status, "held")));
  return { folioId: folio.id, held: round4(deposits.reduce((sum, deposit) => sum + heldOfDeposit(deposit), 0)) };
}

/**
 * POS-096 (D-822): what a desk said of its drawer, for the money a cancellation moves. Nothing said (the night audit, an
 * internal caller) stays nothing said; a desk with no drawer open has its refund refused, recorded on the "refund pending"
 * list and given back from there once a drawer is open: the cash drawer and the folio never disagree.
 */
const drawerOf = (input: DeskDrawerInput): DeskDrawerInput =>
  input.registerSessionId === undefined && input.withoutDrawerReason === undefined ? {} : { registerSessionId: input.registerSessionId ?? null, registerId: input.registerId ?? null, withoutDrawerReason: input.withoutDrawerReason ?? null };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);
const mayFolio = (actor: HotelActor) => mayHotel(actor.viewer, FRONT_DESK_KEYS.folio as unknown as HotelKey);

async function bookingInScope(id: string, actor: HotelActor): Promise<string> {
  const reservationId = idOrNotFound(id, "Booking not found");
  const [row] = await db.select({ id: hotelReservations._id, locationId: hotelReservations.locationId }).from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1);
  if (!row || !canAccessLocation(actor.viewer.scope, row.locationId)) throw new NotFoundError("Booking not found");
  return reservationId;
}

/** The desk cancels a booking: the policy applied in its transaction, then the money settled (see the module comment). */
export async function cancelWithAdvance(id: string, input: CancelWithAdvanceInput, actor: HotelActor): Promise<ReservationView> {
  const fee = input.fee === undefined || input.fee === null ? null : input.fee;
  if (fee !== null && !moneyOk(fee)) throw new ValidationError({ fee: ["An amount of 0 or more"] });
  const reservationId = await bookingInScope(id, actor);
  const advance = await heldAdvanceOf(reservationId);
  if (advance.folioId || fee !== null) requireDesk(actor.viewer, FRONT_DESK_KEYS.folio, "You may not settle a booking's advance or set its cancellation fee");
  await cancelReservation(reservationId, { reason: input.reason, version: input.version, policy: { fee } }, actor.viewer);
  await settleStayOf(reservationId, actor, drawerOf(input));
  return readReservation(reservationId, actor.viewer);
}

/** The desk marks a no-show (lane D's audit calls `markNoShow` itself): the policy in its transaction, then the money. */
export async function noShowWithAdvance(id: string, input: { version?: number } & DeskDrawerInput, actor: HotelActor): Promise<ReservationView> {
  const reservationId = await bookingInScope(id, actor);
  await markNoShow(reservationId, { version: input.version }, actor.viewer);
  await settleStayOf(reservationId, actor, drawerOf(input));
  return readReservation(reservationId, actor.viewer);
}

/** Runs what the booking's settlement still waits on, when the actor may (never throws: a failure is recorded on the row). */
export async function settleStayOf(reservationId: string, actor: HotelActor, drawer: DeskDrawerInput = {}): Promise<void> {
  const [row] = await db.select().from(hotelStaySettlements).where(eq(hotelStaySettlements.reservationId, reservationId)).limit(1);
  if (row && mayFolio(actor)) await runSettlement(row, actor, drawer);
}

interface RefundHow {
  method?: string | null;
  reference?: string | null;
  /** POS-096 (D-822): the desk's drawer the money comes out of (none said: an internal call). */
  drawer?: DeskDrawerInput;
  byHand?: boolean;
}

async function folioClosed(folioId: string): Promise<boolean> {
  const [folio] = await db.select({ status: hotelFolios.status }).from(hotelFolios).where(eq(hotelFolios._id, folioId)).limit(1);
  return !folio || folio.status === "closed";
}

async function runRefund(row: HotelStaySettlementRow, actor: HotelActor, how: RefundHow = {}): Promise<void> {
  if (row.refundStatus !== "pending" && row.refundStatus !== "failed") return;
  const now = new Date();
  const done = { refundStatus: how.byHand ? ("by_hand" as const) : ("done" as const), refundError: null, refundMethod: how.method ?? null, refundReference: clean(how.reference) || null, refundedAt: now, updatedAt: now };
  if (!row.folioId || (await folioClosed(row.folioId))) {
    await db.update(hotelStaySettlements).set(done).where(eq(hotelStaySettlements._id, row._id));
    return;
  }
  try {
    await settleFolio(row.folioId, { ...(how.method ? { refundMethod: how.method } : {}), ...(how.reference ? { refundReference: clean(how.reference) } : {}), ...how.drawer }, actor);
    await db.update(hotelStaySettlements).set(done).where(eq(hotelStaySettlements._id, row._id));
  } catch (error) {
    // Another retry may have closed the folio meanwhile: then it is done, once.
    if (await folioClosed(row.folioId)) await db.update(hotelStaySettlements).set(done).where(eq(hotelStaySettlements._id, row._id));
    else await db.update(hotelStaySettlements).set({ refundStatus: "failed", refundError: messageOf(error), updatedAt: new Date() }).where(eq(hotelStaySettlements._id, row._id));
  }
}

async function bookingNumberOf(reservationId: string): Promise<string> {
  const [booking] = await db.select({ number: hotelReservations.number }).from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1);
  return booking?.number ?? "";
}

const feeLabel = (row: HotelStaySettlementRow, number: string) => `${row.kind === "cancel" ? "Cancellation fee" : "No-show fee"} ${number}${Number(row.feeFromAdvance) > 0 ? " (above the advance)" : ""}`;

/** The fee above the advance billed on account to `customerId` (once: the sale's key). Throws when the sale is refused. */
async function billDue(row: HotelStaySettlementRow, customerId: string, actor: HotelActor): Promise<{ id: string; number: string }> {
  const number = await bookingNumberOf(row.reservationId);
  const folioLines = await folioSaleLines([{ label: feeLabel(row, number), qty: 1, price: round4(Number(row.dueAmount)), customTaxGroup: "none" }]);
  const made = await createSale(
    {
      channel: "backoffice",
      source: "hotel_stay_fee",
      locationId: row.locationId,
      customerId,
      lines: folioLines.lines,
      tenders: [],
      onCredit: true,
      note: `Booking ${number} · ${row.kind === "cancel" ? "cancelled" : "no-show"} · fee ${round4(Number(row.fee))}, ${round4(Number(row.feeFromAdvance))} kept from the advance`.slice(0, 500),
      clientRequestId: `hotel_stay_fee_${row._id}`,
    },
    actor.sale,
    // The fee is the hotel's price, sold as a custom line on a back-office credit sale, as a folio's lines are.
    { trustedPrices: folioLines.trustedPrices, lineTaxGroups: true },
  );
  const sale = made.sale as { _id: unknown; number: string };
  return { id: String(sale._id), number: sale.number };
}

async function runDue(row: HotelStaySettlementRow, actor: HotelActor): Promise<void> {
  if (row.dueStatus !== "pending") return;
  if (!row.payerCustomerId) {
    await db.update(hotelStaySettlements).set({ dueStatus: "review", dueError: "No customer account to bill: take the payment, pick the customer or waive it", updatedAt: new Date() }).where(eq(hotelStaySettlements._id, row._id));
    return;
  }
  try {
    const sale = await billDue(row, row.payerCustomerId, actor);
    await db.update(hotelStaySettlements).set({ dueStatus: "billed", dueError: null, dueSaleId: sale.id, dueSaleNumber: sale.number, resolvedAt: new Date(), resolvedBy: actorIdOf(actor.viewer), updatedAt: new Date() }).where(eq(hotelStaySettlements._id, row._id));
  } catch (error) {
    await db.update(hotelStaySettlements).set({ dueStatus: "review", dueError: messageOf(error), updatedAt: new Date() }).where(eq(hotelStaySettlements._id, row._id));
  }
}

async function runSettlement(row: HotelStaySettlementRow, actor: HotelActor, drawer: DeskDrawerInput = {}): Promise<void> {
  await runRefund(row, actor, { drawer });
  await runDue(row, actor);
}

// ------------------------------------------------------------------ the lists and the desk's actions

export interface StaySettlementView {
  id: string;
  reservationId: string;
  reservationNumber: string;
  bookerName: string;
  locationId: string;
  kind: "cancel" | "no_show";
  folioId: string | null;
  fee: number;
  advance: number;
  feeFromAdvance: number;
  refundAmount: number;
  dueAmount: number;
  payer: { customerId: string; name: string } | null;
  refundStatus: HotelStaySettlementRow["refundStatus"];
  refundError: string | null;
  refundMethod: string | null;
  refundReference: string | null;
  dueStatus: HotelStaySettlementRow["dueStatus"];
  dueError: string | null;
  dueSaleNumber: string | null;
  dueNote: string | null;
  createdAt: string;
  updatedAt: string;
}

async function viewsOf(rows: readonly HotelStaySettlementRow[]): Promise<StaySettlementView[]> {
  if (!rows.length) return [];
  const bookings = await db.select({ id: hotelReservations._id, number: hotelReservations.number, bookerName: hotelReservations.bookerName }).from(hotelReservations).where(inArray(hotelReservations._id, rows.map((row) => row.reservationId)));
  const payerIds = rows.map((row) => row.payerCustomerId).filter((id): id is string => Boolean(id));
  const payers = payerIds.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, payerIds)) : [];
  return rows.map((row) => {
    const booking = bookings.find((entry) => entry.id === row.reservationId);
    const payer = row.payerCustomerId ? payers.find((entry) => entry.id === row.payerCustomerId) : undefined;
    return {
      id: row._id,
      reservationId: row.reservationId,
      reservationNumber: booking?.number ?? "",
      bookerName: booking?.bookerName ?? "",
      locationId: row.locationId,
      kind: row.kind,
      folioId: row.folioId ?? null,
      fee: round4(Number(row.fee)),
      advance: round4(Number(row.advance)),
      feeFromAdvance: round4(Number(row.feeFromAdvance)),
      refundAmount: round4(Number(row.refundAmount)),
      dueAmount: round4(Number(row.dueAmount)),
      payer: row.payerCustomerId ? { customerId: row.payerCustomerId, name: payer?.name ?? "" } : null,
      refundStatus: row.refundStatus,
      refundError: row.refundError ?? null,
      refundMethod: row.refundMethod ?? null,
      refundReference: row.refundReference ?? null,
      dueStatus: row.dueStatus,
      dueError: row.dueError ?? null,
      dueSaleNumber: row.dueSaleNumber ?? null,
      dueNote: row.dueNote ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

/** What waits: refunds pending or failed, and fees to collect (any front-desk reader, their branches), newest first, at most 200. */
export async function pendingSettlements(query: { locationId?: string }, actor: HotelActor): Promise<StaySettlementView[]> {
  requireDesk(actor.viewer, FRONT_DESK_READERS);
  const rows = await db
    .select()
    .from(hotelStaySettlements)
    .where(or(inArray(hotelStaySettlements.refundStatus, ["pending", "failed"]), inArray(hotelStaySettlements.dueStatus, ["pending", "review"]))!)
    .orderBy(desc(hotelStaySettlements.createdAt))
    .limit(200);
  const locationId = isId(query.locationId) ? query.locationId.toLowerCase() : null;
  return viewsOf(rows.filter((row) => canAccessLocation(actor.viewer.scope, row.locationId) && (!locationId || row.locationId === locationId)));
}

/** A booking's settlement (null: none). */
export async function settlementOfBooking(reservationId: string, actor: HotelActor): Promise<StaySettlementView | null> {
  requireDesk(actor.viewer, FRONT_DESK_READERS);
  const id = await bookingInScope(reservationId, actor);
  const [row] = await db.select().from(hotelStaySettlements).where(eq(hotelStaySettlements.reservationId, id)).limit(1);
  return row ? ((await viewsOf([row]))[0] ?? null) : null;
}

/** The settlement locked for a desk action (its branch checked). */
async function settlementFor(id: string, actor: HotelActor): Promise<HotelStaySettlementRow> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const settlementId = idOrNotFound(id, "Settlement not found");
  const [row] = await db.select().from(hotelStaySettlements).where(eq(hotelStaySettlements._id, settlementId)).limit(1);
  if (!row || !canAccessLocation(actor.viewer.scope, row.locationId)) throw new NotFoundError("Settlement not found");
  return row;
}

async function answer(id: string): Promise<StaySettlementView> {
  const [row] = await db.select().from(hotelStaySettlements).where(eq(hotelStaySettlements._id, id)).limit(1);
  return (await viewsOf([row!]))[0]!;
}

async function logged(actor: HotelActor, row: HotelStaySettlementRow, event: string, metadata: Record<string, unknown> = {}): Promise<void> {
  const number = await bookingNumberOf(row.reservationId);
  await audit(actor.audit, { action: "UPDATE", resource: "hotelStaySettlement", resourceId: row._id, resourceName: number, metadata: { event, kind: row.kind, ...metadata } });
}

/** Tries again what waits (the refund as it was, a due still pending). */
export async function retrySettlement(id: string, input: DeskDrawerInput, actor: HotelActor): Promise<StaySettlementView> {
  const row = await settlementFor(id, actor);
  failIf(deskDrawerProblems(input));
  await runRefund(row, actor, { drawer: drawerOf(input) });
  await runDue(row, actor);
  await logged(actor, row, "retried");
  return answer(row._id);
}

/** The refund was given outside (a wallet's merchant portal, a bank transfer): recorded once, with how and its reference. */
export async function refundByHand(id: string, input: { method: string; reference: string } & DeskDrawerInput, actor: HotelActor): Promise<StaySettlementView> {
  const row = await settlementFor(id, actor);
  const problems: Record<string, string[]> = {};
  if (!isDeskTender(input.method)) problems.method = ["A way it was given back: cash, card, bank, bKash, Nagad, Rocket or other"];
  const reference = clean(input.reference);
  if (!reference) problems.reference = ["Write the refund's reference"];
  else if (reference.length > 120) problems.reference = ["At most 120 characters"];
  Object.assign(problems, deskDrawerProblems(input));
  if (Object.keys(problems).length) throw new ValidationError(problems);
  if (row.refundStatus !== "pending" && row.refundStatus !== "failed") throw new ConflictError("This refund is settled already");
  await runRefund(row, actor, { method: input.method, reference, ...(input.method === "cash" ? { drawer: drawerOf(input) } : {}), byHand: true });
  const after = await answer(row._id);
  if (after.refundStatus === "failed") throw new ConflictError(after.refundError ?? "The refund could not be recorded");
  await logged(actor, row, "refunded_by_hand", { method: input.method, reference, amount: after.refundAmount });
  return after;
}

/**
 * A fee to collect: `bill` it on account to a customer (the payer the booking's dues go to; their credit limit and hold apply),
 * `pay` it now (a paid sale by a desk tender), or `waive` it with a reason. Once: a settled due is 409.
 */
export async function collectDue(
  id: string,
  input: { action: "bill" | "pay" | "waive"; customerId?: string | null; method?: string | null; reference?: string | null; reason?: string | null } & DeskDrawerInput,
  actor: HotelActor,
): Promise<StaySettlementView> {
  const row = await settlementFor(id, actor);
  failIf(deskDrawerProblems(input));
  if (row.dueStatus !== "pending" && row.dueStatus !== "review") throw new ConflictError("This fee is settled already");
  const now = new Date();
  const by = actorIdOf(actor.viewer);
  if (input.action === "waive") {
    const reason = clean(input.reason);
    if (!reason) throw new ValidationError({ reason: ["Say why the fee is waived"] });
    if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });
    await withTransaction("hotel.staySettlement.waive", async (tx) => {
      const [fresh] = await tx.select().from(hotelStaySettlements).where(eq(hotelStaySettlements._id, row._id)).limit(1).for("update");
      if (!fresh || (fresh.dueStatus !== "pending" && fresh.dueStatus !== "review")) throw new ConflictError("This fee is settled already");
      await tx.update(hotelStaySettlements).set({ dueStatus: "waived", dueNote: reason, dueError: null, resolvedAt: now, resolvedBy: by, updatedAt: now }).where(eq(hotelStaySettlements._id, row._id));
    });
    await logged(actor, row, "due_waived", { amount: round4(Number(row.dueAmount)), reason });
    return answer(row._id);
  }
  if (input.action === "bill") {
    const customerId = input.customerId ? input.customerId.toLowerCase() : row.payerCustomerId;
    if (!customerId || !isId(customerId)) throw new ValidationError({ customerId: ["Pick the customer who pays"] });
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
    try {
      const sale = await billDue(row, customerId, actor);
      await db.update(hotelStaySettlements).set({ dueStatus: "billed", payerCustomerId: customerId, dueSaleId: sale.id, dueSaleNumber: sale.number, dueError: null, resolvedAt: now, resolvedBy: by, updatedAt: now }).where(eq(hotelStaySettlements._id, row._id));
    } catch (error) {
      await db.update(hotelStaySettlements).set({ dueStatus: "review", dueError: messageOf(error), updatedAt: new Date() }).where(eq(hotelStaySettlements._id, row._id));
      throw error;
    }
    await logged(actor, row, "due_billed", { amount: round4(Number(row.dueAmount)), customerId });
    return answer(row._id);
  }
  if (input.action !== "pay") throw new ValidationError({ action: ["Bill, pay or waive"] });
  if (!isDeskTender(input.method)) throw new ValidationError({ method: ["A way to pay: cash, card, bank, bKash, Nagad, Rocket or other"] });
  if (clean(input.reference).length > 120) throw new ValidationError({ reference: ["At most 120 characters"] });
  const number = await bookingNumberOf(row.reservationId);
  const amount = round4(Number(row.dueAmount));
  // POS-096 (D-822): the fee paid at the desk goes into its drawer, as a folio's payment does.
  const drawer = await withTransaction("hotel.staySettlement.drawer", (tx) => deskDrawerIn(tx, drawerOf(input), { locationId: row.locationId, viewer: actor.viewer }));
  const without = withoutDrawerNote(drawer);
  const folioLines = await folioSaleLines([{ label: feeLabel(row, number), qty: 1, price: amount, customTaxGroup: "none" }]);
  const made = await createSale(
    {
      channel: "backoffice",
      source: "hotel_stay_fee",
      locationId: row.locationId,
      customerId: row.payerCustomerId ?? null,
      ...(drawer.registerSessionId ? { registerSessionId: drawer.registerSessionId } : {}),
      lines: folioLines.lines,
      tenders: [{ kind: input.method as TenderKind, amount, ...(clean(input.reference) ? { reference: clean(input.reference) } : {}) }],
      note: `Booking ${number} · ${row.kind === "cancel" ? "cancelled" : "no-show"} · fee paid${without ? ` · ${without}` : ""}`.slice(0, 500),
      clientRequestId: `hotel_stay_fee_paid_${row._id}`,
    },
    actor.sale,
    { trustedPrices: folioLines.trustedPrices, lineTaxGroups: true },
  );
  const sale = made.sale as { _id: unknown; number: string };
  await db.update(hotelStaySettlements).set({ dueStatus: "paid", dueSaleId: String(sale._id), dueSaleNumber: sale.number, dueError: null, resolvedAt: now, resolvedBy: by, updatedAt: now }).where(eq(hotelStaySettlements._id, row._id));
  await logged(actor, row, "due_paid", { amount, method: input.method, sale: sale.number });
  return answer(row._id);
}
