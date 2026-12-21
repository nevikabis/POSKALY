import { and, between, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelFolioLines, hotelFolios, hotelReservations, hotelRoomNights, hotelRooms, type HotelFolioRow } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "../../api/errors";
import { registerTenderKind } from "@/lib/port-shims/tender-settlement";
import { roomChargeOffered } from "../../settings/sections/tenders";
import { addDays, hotelOn, isId, shopToday } from "../hotel-access";
import { addHotelMoneyEvent } from "../money/hotel-money-postings";
import { openLines } from "./folio-rules";
import { insertFolioLine, openBillOf } from "./folio-store";

/**
 * BT H2 Hotel (D-784; reserved seam 5, the open tender registry): `room_charge`, a sale charged to an in-house guest's folio,
 * registered through sales/tender-modules.ts (which every sale path loads). A module kind outside Settings → Payments' catalogue: never in the drawer, online only (the folio
 * lives on the server), on the till's and the back office's channels.
 *
 * - **The restaurant and the till.** The tender names the stay by its folio (`meta.folioId`), its booking
 *   (`meta.reservationId`), or by what the cashier types as the reference: the booking's number (HR-000123) or the room's
 *   number at the sale's branch. Only an in-house booking at the sale's branch is charged, to its room's folio when the room has
 *   one, else its guest folio, while that folio is open. Settle (in the sale's transaction): one `room_charge` line of the
 *   tender's amount, the sale named (once per sale: `hotel_folio_lines_sale_key`), and the `room_charge` money row moving the
 *   amount onto the payer's guest ledger (hotel-money-postings.ts). A void takes it back with a reversing line and
 *   `room_charge_void`, while the folio is open (a billed or closed folio refuses the void).
 * - **The final bill.** The folio's own final sale (folio-billing.ts, source `hotel_folio`) is paid by this kind with
 *   `meta.final`: its amount is the sale's total (tax included); settle marks the folio's unbilled lines billed by the sale,
 *   writes the sale on the folio (`billed`, once: `hotel_folios_final_sale_key`) and the `final_bill` money row. A final bill is
 *   never voided (the folio is settled from it).
 */
export const ROOM_CHARGE_TENDER = "room_charge";
export const HOTEL_FOLIO_SOURCE = "hotel_folio";

interface RoomChargeMeta {
  folioId?: unknown;
  reservationId?: unknown;
  final?: unknown;
  version?: number;
}

const metaOf = (value: unknown): RoomChargeMeta => (value && typeof value === "object" ? (value as RoomChargeMeta) : {});

/** The in-house stay a till's room charge names, and the folio it goes to (no write). Internal. */
export async function roomChargeTarget(meta: RoomChargeMeta, reference: string, locationId: string): Promise<{ folio: HotelFolioRow; reservationNumber: string; roomNumber: string | null }> {
  let reservationId: string | null = isId(meta.reservationId) ? meta.reservationId.toLowerCase() : null;
  let reservationRoomId: string | null = null;
  let roomNumber: string | null = null;
  let folio: HotelFolioRow | undefined;
  if (isId(meta.folioId)) {
    [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, meta.folioId.toLowerCase())).limit(1);
    if (!folio || !folio.reservationId) throw new ValidationError("This folio is not a stay's: charge the room's folio");
    reservationId = folio.reservationId;
  } else if (!reservationId && reference) {
    const [byNumber] = await db.select({ id: hotelReservations._id }).from(hotelReservations).where(and(eq(hotelReservations.number, reference.toUpperCase()), eq(hotelReservations.locationId, locationId))).limit(1);
    if (byNumber) reservationId = byNumber.id;
    else {
      // A room's number: the in-house stay sleeping in it last night or tonight.
      const today = await shopToday();
      const nights = await db
        .select({ reservationId: hotelRoomNights.reservationId, reservationRoomId: hotelRoomNights.reservationRoomId, number: hotelRooms.number })
        .from(hotelRoomNights)
        .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
        .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
        .where(and(eq(hotelRoomNights.locationId, locationId), eq(hotelRoomNights.status, "active"), eq(hotelReservations.status, "in_house"), between(hotelRoomNights.night, addDays(today, -1), today)));
      const match = nights.find((night) => night.number.toLowerCase() === reference.toLowerCase());
      if (match) {
        reservationId = match.reservationId;
        reservationRoomId = match.reservationRoomId;
        roomNumber = match.number;
      }
    }
  }
  if (!reservationId) throw new ValidationError("Name the guest's room or booking to charge");
  const [reservation] = await db.select().from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1);
  if (!reservation || reservation.locationId !== locationId) throw new ValidationError("No guest of this branch has that room or booking");
  if (reservation.status !== "in_house") throw new ValidationError(`Booking ${reservation.number} is not in the house: only an in-house guest's room is charged`);
  if (!folio) {
    const folios = await db.select().from(hotelFolios).where(and(eq(hotelFolios.reservationId, reservation._id), inArray(hotelFolios.kind, ["guest", "room"])));
    const guest = folios.find((row) => row.kind === "guest");
    // A room named by its number: its own folio, else the guest's; never another room's.
    folio = reservationRoomId ? (folios.find((row) => row.kind === "room" && row.reservationRoomId === reservationRoomId && row.status === "open") ?? guest) : await openBillOf(db, reservation, folios);
  }
  if (!folio || folio.reservationId !== reservation._id) throw new ValidationError(`Booking ${reservation.number} has no folio to charge`);
  if (folio.status !== "open") throw new ValidationError(`Folio ${folio.number} is ${folio.status}: the room cannot be charged`);
  return { folio, reservationNumber: reservation.number, roomNumber };
}

async function lockedFolio(tx: Tx, folioId: string): Promise<HotelFolioRow> {
  const [row] = await tx.select().from(hotelFolios).where(eq(hotelFolios._id, folioId)).limit(1).for("update");
  if (!row) throw new ValidationError("The folio is gone");
  return row;
}

registerTenderKind({
  kind: ROOM_CHARGE_TENDER,
  online: true,
  drawer: false,
  requiresCustomer: false,
  reference: true,
  channels: ["pos", "backoffice"],
  // A final folio bill uses this tender internally even when till room charge is switched off.
  enabledBy: () => hotelOn(),

  async validate(tender, context) {
    if (context.offlineReplay) throw new ValidationError("A room is charged online only");
    if (!(await hotelOn())) throw new ValidationError("Charging a room is a hotel's");
    const meta = metaOf(tender.meta);
    const locationId = context.context?.locationId ?? "";
    const fromFolio = context.context?.source === HOTEL_FOLIO_SOURCE;
    if (meta.final === true) {
      if (!fromFolio || !isId(meta.folioId)) throw new ValidationError("A folio's final bill is made from the folio");
      const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, meta.folioId.toLowerCase())).limit(1);
      if (!folio || folio.locationId !== locationId) throw new ValidationError("This folio is not the branch's");
      if (folio.status !== "open" || folio.finalSaleId) throw new ValidationError(`Folio ${folio.number} is billed already`);
      // The final bill pays the sale whole: its amount is the sale's total, its tax included.
      return { kind: tender.kind, amount: context.total, reference: folio.number, meta: { folioId: folio._id, final: true, version: meta.version } };
    }
    if (fromFolio) throw new ValidationError("A folio's final bill names its folio");
    // HC lane B (D-811, HC-01): Settings → Ways to pay may switch Room charge off (on by default for a hotel).
    if (!roomChargeOffered(context.settings.tenders, true)) throw new ValidationError("Room charge is switched off in Settings → Ways to pay");
    const reference = String(tender.reference ?? "").trim().slice(0, 40);
    const target = await roomChargeTarget(meta, reference, locationId);
    const label = `${target.reservationNumber}${target.roomNumber ? ` · Room ${target.roomNumber}` : ""}`;
    return { kind: tender.kind, amount: tender.amount, reference: label, meta: { folioId: target.folio._id, reservationId: target.folio.reservationId } };
  },

  async settle(tender, context) {
    if (tender.settlement && typeof tender.settlement.folioId === "string") return tender.settlement;
    const meta = metaOf(tender.meta);
    if (!isId(meta.folioId)) throw new ValidationError("The room charge names no folio");
    const folio = await lockedFolio(context.tx, meta.folioId.toLowerCase());
    const sale = context.sale;
    if (meta.final === true) {
      if (folio.status !== "open" || folio.finalSaleId) throw new ValidationError(`Folio ${folio.number} is billed already`);
      if (meta.version !== folio.version) throw new ConflictError("The folio changed. Preview the bill again.", { code: "FOLIO_CHANGED", version: folio.version });
      const lines = await context.tx.select().from(hotelFolioLines).where(eq(hotelFolioLines.folioId, folio._id));
      const unbilled = openLines(lines).filter((line) => line.billedSaleId === null).map((line) => line._id);
      if (unbilled.length) await context.tx.update(hotelFolioLines).set({ billedSaleId: sale._id }).where(inArray(hotelFolioLines._id, unbilled));
      const now = context.now;
      await context.tx
        .update(hotelFolios)
        .set({ status: "billed", finalSaleId: sale._id, finalSaleNumber: sale.number, finalTotal: tender.amount, billedAt: now, version: folio.version + 1, updatedAt: now })
        .where(eq(hotelFolios._id, folio._id));
      await addHotelMoneyEvent(context.tx, { kind: "final_bill", folioId: folio._id, saleId: sale._id, amount: tender.amount, locationId: folio.locationId, customerId: folio.payerCustomerId ?? null, note: `${folio.number} · ${sale.number}`, actorId: isId(context.operator.id) ? context.operator.id.toLowerCase() : null });
      return { folioId: folio._id, final: true };
    }
    if (folio.status !== "open") throw new ValidationError(`Folio ${folio.number} is ${folio.status}: the room cannot be charged`);
    const [reservation] = folio.reservationId ? await context.tx.select({ status: hotelReservations.status }).from(hotelReservations).where(eq(hotelReservations._id, folio.reservationId)).limit(1) : [];
    if (!reservation || reservation.status !== "in_house") throw new ValidationError("Only an in-house guest's room is charged");
    const [already] = await context.tx.select({ id: hotelFolioLines._id }).from(hotelFolioLines).where(and(eq(hotelFolioLines.sourceSaleId, sale._id), eq(hotelFolioLines.kind, "room_charge"), eq(hotelFolioLines.entry, "charge"))).limit(1);
    if (already) throw new ValidationError("A sale charges a room once");
    const lineId = await insertFolioLine(context.tx, {
      folioId: folio._id,
      reservationId: folio.reservationId ?? null,
      kind: "room_charge",
      description: `Sale ${sale.number}`,
      quantity: 1,
      unitPrice: tender.amount,
      amount: tender.amount,
      sourceSaleId: sale._id,
      sourceSaleNumber: sale.number,
      billedSaleId: sale._id,
      postedBy: isId(context.operator.id) ? context.operator.id.toLowerCase() : null,
    });
    await addHotelMoneyEvent(context.tx, { kind: "room_charge", folioId: folio._id, saleId: sale._id, amount: tender.amount, locationId: folio.locationId, customerId: folio.payerCustomerId ?? null, note: `${folio.number} · ${sale.number}`, actorId: isId(context.operator.id) ? context.operator.id.toLowerCase() : null });
    await context.tx.update(hotelFolios).set({ version: folio.version + 1, updatedAt: context.now }).where(eq(hotelFolios._id, folio._id));
    return { folioId: folio._id, lineId };
  },

  async reverse(tender, context) {
    const meta = metaOf(tender.meta);
    if (meta.final === true) throw new ValidationError("A folio's final bill is not voided: the folio is settled from it");
    if (!isId(meta.folioId)) return;
    const sale = context.sale;
    // The charge may have moved to another folio since (a company's): it is taken back where it is now.
    const charged = await context.tx.select({ folioId: hotelFolioLines.folioId }).from(hotelFolioLines).where(and(eq(hotelFolioLines.sourceSaleId, sale._id), eq(hotelFolioLines.kind, "room_charge")));
    const folioIds = [...new Set(charged.map((line) => line.folioId))];
    if (!folioIds.length) return;
    const lines = await context.tx.select().from(hotelFolioLines).where(inArray(hotelFolioLines.folioId, folioIds));
    const open = openLines(lines).find((line) => line.sourceSaleId === sale._id && line.kind === "room_charge");
    if (!open) return;
    const where = await lockedFolio(context.tx, open.folioId);
    if (where.status !== "open") throw new ValidationError(`Folio ${where.number} is ${where.status}: this sale is on it and cannot be voided`);
    await insertFolioLine(context.tx, {
      folioId: where._id,
      reservationId: open.reservationId ?? null,
      kind: "room_charge",
      entry: "reversal",
      description: `Voided: sale ${sale.number}`,
      quantity: 1,
      unitPrice: open.unitPrice,
      amount: -open.amount,
      ofLineId: open._id,
      sourceSaleId: sale._id,
      sourceSaleNumber: sale.number,
      billedSaleId: sale._id,
      reason: "Sale voided",
      postedBy: isId(context.operator.id) ? context.operator.id.toLowerCase() : null,
    });
    await addHotelMoneyEvent(context.tx, { kind: "room_charge_void", folioId: where._id, saleId: sale._id, amount: open.amount, locationId: where.locationId, customerId: where.payerCustomerId ?? null, note: `${where.number} · ${sale.number}`, actorId: isId(context.operator.id) ? context.operator.id.toLowerCase() : null });
    await context.tx.update(hotelFolios).set({ version: where.version + 1, updatedAt: context.now }).where(eq(hotelFolios._id, where._id));
  },
});
