import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelFolioLines,
  hotelFolios,
  hotelReservations,
  hotelRoomNights,
  hotelRooms,
  hotelRoomTypes,
  type HotelFolioLineKind,
  type HotelFolioRow,
  type HotelReservationRow,
} from "@/lib/pg/schema";
import { TransactionRetryError, withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { clean, idOrNotFound, isDay, isId, moneyOk, problemsBag, failIf, round4, shopToday, type HotelViewer } from "../hotel-access";
import { addHotelMoneyEvent } from "../money/hotel-money-postings";
import { openLines, splitParts } from "./folio-rules";
import { bumpFolio, chargeFolioFor, folioLinesOf, insertFolioLine, lockFolio, prepareFolioNumber, readFolio, requireOpenFolio, type FolioView } from "./folio-store";

/**
 * BT H2 Hotel (D-784): what goes on a folio and comes off it, never by editing a line.
 *
 * - **Room nights** from `hotel_room_nights` at their posted amounts (never priced again), once each
 *   (`hotel_folio_lines_room_night_key`): the nights slept (before today) when the desk runs the night audit, every night left
 *   at check-out. A night clash of two audits at once is run again and finds them posted.
 * - **Extras, damages, adjustments** typed by the desk (`hotel.folio`): a description, a quantity, a unit price; damages with a
 *   reason. Early check-in and late check-out are posted by the front desk (front-desk/stay-time-charges.ts).
 * - **Reversal**: a line naming the one it takes back (its amount negated), once per line, with a reason. A sale charged to the
 *   room is taken back by voiding that sale (its tender's reverse), never here.
 * - **Transfer**: lines moved to another open folio of the same branch (a company's, a group's, a room's): a `transfer_out` on
 *   this folio and a `transfer_in` on the other, each naming its line; a line a sale already billed (a room charge) moves its
 *   money between the two payers' guest ledgers (`transfer`).
 */

// HC lane B (D-811, HC-05): + `fnb`, food and drink posted at the desk (the folio tax map's F&B group; the service charge's F&B base).
export const DESK_CHARGE_KINDS = ["extra", "damage", "adjustment", "fnb"] as const;
export type DeskChargeKind = (typeof DESK_CHARGE_KINDS)[number];

const NIGHT_LINE_KEY = "hotel_folio_lines_room_night_key";

export interface ChargeInput {
  kind: DeskChargeKind;
  description: string;
  quantity?: number;
  unitPrice: number;
  reason?: string | null;
  night?: string | null;
  version?: number;
}

/** The problems of a typed charge, by field (pure). */
export function chargeProblems(input: ChargeInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!DESK_CHARGE_KINDS.includes(input.kind)) add("kind", "An extra, food and drink, damages or an adjustment");
  const description = clean(input.description);
  if (!description) add("description", "What is charged");
  else if (description.length > 200) add("description", "At most 200 characters");
  const quantity = input.quantity ?? 1;
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100_000) add("quantity", "A quantity above 0");
  if (!moneyOk(input.unitPrice) || input.unitPrice <= 0) add("unitPrice", "A price above 0");
  if (input.kind === "damage" && !clean(input.reason)) add("reason", "Say what was damaged");
  if (clean(input.reason).length > 300) add("reason", "At most 300 characters");
  if (input.night !== undefined && input.night !== null && !isDay(input.night)) add("night", "A day as YYYY-MM-DD");
  return problems;
}

/** Posts a typed charge (an extra, damages, an adjustment) on an open folio. */
export async function postCharge(folioId: string, input: ChargeInput, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  failIf(chargeProblems(input));
  const quantity = input.quantity ?? 1;
  const amount = round4(quantity * input.unitPrice);
  if (!(amount > 0)) throw new ValidationError({ unitPrice: ["The charge comes to 0"] });
  const id = await withTransaction("hotel.folio.charge", async (tx) => {
    const folio = await lockFolio(tx, folioId, actor.viewer, input.version);
    requireOpenFolio(folio);
    const lineId = await insertFolioLine(tx, {
      folioId: folio._id,
      reservationId: folio.reservationId ?? null,
      kind: input.kind,
      description: clean(input.description),
      night: input.night ?? null,
      quantity,
      unitPrice: input.unitPrice,
      amount,
      reason: input.reason ?? null,
      postedBy: actorIdOf(actor.viewer),
    });
    await bumpFolio(tx, folio);
    await audit(actor.audit, { action: "UPDATE", resource: "hotelFolio", resourceId: folio._id, resourceName: folio.number, metadata: { event: "charge", kind: input.kind, lineId, amount, reason: input.reason ?? null } }, { tx });
    return folio._id;
  });
  return readFolio(id, actor.viewer);
}

/**
 * Posts a booking's room nights before `beforeNight` that no folio holds yet, each to its folio (folio-store.ts
 * `chargeFolioFor`), at its posted amount, inside the caller's transaction. Answers how many were posted.
 */
export async function postRoomNightsIn(tx: Tx, reservation: HotelReservationRow, beforeNight: string, actorId: string | null): Promise<number> {
  const nights = await tx
    .select({ night: hotelRoomNights, roomNumber: hotelRooms.number, typeName: hotelRoomTypes.name })
    .from(hotelRoomNights)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRoomNights.roomTypeId))
    .where(and(eq(hotelRoomNights.reservationId, reservation._id), eq(hotelRoomNights.status, "active"), lt(hotelRoomNights.night, beforeNight)))
    .orderBy(asc(hotelRoomNights.night));
  if (!nights.length) return 0;
  const posted = await tx
    .select({ roomNightId: hotelFolioLines.roomNightId })
    .from(hotelFolioLines)
    .where(and(inArray(hotelFolioLines.roomNightId, nights.map((entry) => entry.night._id)), eq(hotelFolioLines.entry, "charge"), eq(hotelFolioLines.kind, "room_night")));
  const done = new Set(posted.map((row) => row.roomNightId));
  const touched = new Map<string, HotelFolioRow>();
  let count = 0;
  for (const { night, roomNumber, typeName } of nights) {
    if (done.has(night._id) || !(night.amount > 0)) continue;
    const folio = await chargeFolioFor(tx, reservation, night.reservationRoomId, "room_night", actorId);
    await insertFolioLine(tx, {
      folioId: folio._id,
      reservationId: reservation._id,
      kind: "room_night",
      description: `Room ${roomNumber} · ${typeName} · night of ${night.night}`,
      night: night.night,
      quantity: 1,
      unitPrice: night.amount,
      amount: night.amount,
      roomNightId: night._id,
      postedBy: actorId,
    });
    touched.set(folio._id, folio);
    count += 1;
  }
  for (const folio of touched.values()) {
    const [fresh] = await tx.select().from(hotelFolios).where(eq(hotelFolios._id, folio._id)).limit(1);
    if (fresh) await bumpFolio(tx, fresh);
  }
  return count;
}

/** A night posted twice by two audits at once: run the transaction again (it then finds the night posted). */
export function retryOnNightLine(error: unknown): never {
  if (uniqueViolationConstraint(error) === NIGHT_LINE_KEY) throw new TransactionRetryError("A room night was posted meanwhile", error);
  throw error;
}

/** The night audit of one in-house booking: the nights slept (before today) onto its folios. Answers how many were posted. */
export async function postStayNights(reservationId: string, actor: HotelActor): Promise<{ posted: number }> {
  requireDesk(actor.viewer, [FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio]);
  const id = idOrNotFound(reservationId, "Booking not found");
  const today = await shopToday();
  await prepareFolioNumber();
  const posted = await withTransaction("hotel.folio.nights", async (tx) => {
    try {
      const [reservation] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, id)).limit(1).for("update");
      if (!reservation || !canAccessLocation(actor.viewer.scope, reservation.locationId)) throw new NotFoundError("Booking not found");
      if (reservation.status !== "in_house") throw new ConflictError("Only an in-house stay's nights are posted");
      return await postRoomNightsIn(tx, reservation, today, actorIdOf(actor.viewer));
    } catch (error) {
      retryOnNightLine(error);
    }
  });
  return { posted };
}

/** The night audit of a branch: every in-house stay's slept nights. Answers the stays and the nights posted. */
export async function nightAudit(locationId: string, actor: HotelActor): Promise<{ stays: number; posted: number }> {
  requireDesk(actor.viewer, [FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio]);
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Pick the branch"] });
  const branch = locationId.toLowerCase();
  if (!canAccessLocation(actor.viewer.scope, branch)) throw new NotFoundError("Not found");
  const stays = await db.select({ id: hotelReservations._id }).from(hotelReservations).where(and(eq(hotelReservations.locationId, branch), eq(hotelReservations.status, "in_house")));
  let posted = 0;
  for (const stay of stays) posted += (await postStayNights(stay.id, actor)).posted;
  return { stays: stays.length, posted };
}

/** Takes one open line off the folio with a reason (a reversing line naming it). */
export async function reverseLine(folioId: string, lineId: string, input: { reason: string; version?: number }, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const target = idOrNotFound(lineId, "Folio line not found");
  const reason = clean(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say why it is taken off"] });
  if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });
  try {
    const id = await withTransaction("hotel.folio.reverse", async (tx) => {
      const folio = await lockFolio(tx, folioId, actor.viewer, input.version);
      requireOpenFolio(folio);
      const lines = await folioLinesOf(tx, folio._id);
      const line = lines.find((entry) => entry._id === target);
      if (!line) throw new NotFoundError("Folio line not found");
      if (!openLines(lines).some((entry) => entry._id === line._id)) throw new ConflictError("This line is already off the folio");
      if (line.kind === "room_charge") throw new ConflictError(`This charge is sale ${line.sourceSaleNumber ?? ""}'s: void that sale to take it back`);
      await insertFolioLine(tx, {
        folioId: folio._id,
        reservationId: line.reservationId ?? null,
        kind: line.kind,
        entry: "reversal",
        description: `Reversed: ${line.description}`,
        night: line.night ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        amount: -line.amount,
        ofLineId: line._id,
        reason,
        postedBy: actorIdOf(actor.viewer),
      });
      await bumpFolio(tx, folio);
      await audit(actor.audit, { action: "UPDATE", resource: "hotelFolio", resourceId: folio._id, resourceName: folio.number, metadata: { event: "reversal", lineId: line._id, amount: line.amount, reason } }, { tx });
      return folio._id;
    });
    return readFolio(id, actor.viewer);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "hotel_folio_lines_reversal_key") throw new ConflictError("This line is already reversed");
    throw error;
  }
}

/** Moves open lines to another open folio of the branch (see the module comment). */
export async function transferLines(folioId: string, input: { lineIds: string[]; toFolioId: string; version?: number }, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  if (!Array.isArray(input.lineIds) || input.lineIds.length === 0 || input.lineIds.length > 500 || input.lineIds.some((id) => !isId(id))) throw new ValidationError({ lineIds: ["Pick the lines to move"] });
  if (!isId(input.toFolioId)) throw new ValidationError({ toFolioId: ["Pick the folio to move them to"] });
  const sourceId = idOrNotFound(folioId, "Folio not found");
  const targetId = input.toFolioId.toLowerCase();
  if (sourceId === targetId) throw new ValidationError({ toFolioId: ["Another folio"] });
  const wanted = new Set(input.lineIds.map((id) => id.toLowerCase()));
  try {
    const id = await withTransaction("hotel.folio.transfer", async (tx) => {
      // Both folios locked in one order, so two moves the other way round never wait on each other.
      const [first, second] = [sourceId, targetId].sort();
      const locked = new Map<string, HotelFolioRow>();
      for (const folio of [first!, second!]) locked.set(folio, await lockFolio(tx, folio, actor.viewer, folio === sourceId ? input.version : undefined));
      const source = locked.get(sourceId)!;
      const target = locked.get(targetId)!;
      requireOpenFolio(source);
      requireOpenFolio(target);
      if (source.locationId !== target.locationId) throw new ValidationError({ toFolioId: ["A folio of the same branch"] });
      const lines = await folioLinesOf(tx, source._id);
      const open = new Map(openLines(lines).map((line) => [line._id, line]));
      const moving = [...wanted].map((lineId) => open.get(lineId));
      if (moving.some((line) => !line)) throw new ValidationError({ lineIds: ["A line that is no longer on this folio"] });
      const actorId = actorIdOf(actor.viewer);
      let billedMoved = 0;
      for (const line of moving as NonNullable<(typeof moving)[number]>[]) {
        await insertFolioLine(tx, {
          folioId: source._id,
          reservationId: line.reservationId ?? null,
          kind: line.kind,
          entry: "transfer_out",
          description: `Moved to ${target.number}: ${line.description}`.slice(0, 200),
          night: line.night ?? null,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          amount: -line.amount,
          ofLineId: line._id,
          postedBy: actorId,
        });
        await insertFolioLine(tx, {
          folioId: target._id,
          reservationId: line.reservationId ?? null,
          kind: line.kind as HotelFolioLineKind,
          entry: "transfer_in",
          description: line.description,
          night: line.night ?? null,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          amount: line.amount,
          ofLineId: line._id,
          roomNightId: line.roomNightId ?? null,
          sourceSaleId: line.sourceSaleId ?? null,
          sourceSaleNumber: line.sourceSaleNumber ?? null,
          billedSaleId: line.billedSaleId ?? null,
          reason: `From ${source.number}`,
          postedBy: actorId,
        });
        if (line.billedSaleId) billedMoved = round4(billedMoved + line.amount);
      }
      // A charge a sale already billed sits on the old payer's guest ledger: it moves with the line.
      if (billedMoved > 0 && (source.payerCustomerId ?? null) !== (target.payerCustomerId ?? null)) {
        await addHotelMoneyEvent(tx, { kind: "transfer", folioId: target._id, amount: billedMoved, locationId: source.locationId, customerId: source.payerCustomerId ?? null, toCustomerId: target.payerCustomerId ?? null, note: `${source.number} → ${target.number}`, actorId });
      }
      await bumpFolio(tx, source);
      await bumpFolio(tx, target);
      await audit(actor.audit, { action: "UPDATE", resource: "hotelFolio", resourceId: source._id, resourceName: source.number, metadata: { event: "transfer", to: target.number, lines: moving.length } }, { tx });
      return source._id;
    });
    return readFolio(id, actor.viewer);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "hotel_folio_lines_transfer_key") throw new ConflictError("A line was moved meanwhile: open the folio again");
    throw error;
  }
}

/**
 * BT H6 (D-790): splits one open, unbilled line between this folio and another open folio of the branch (a company pays
 * part of a room night, the guest the rest): a `split_out` taking the line off whole and two `split_in` lines naming it,
 * the part moved on the other folio and the part kept on this one, each at quantity 1 and its amount (append-only; a line is
 * split once: `hotel_folio_lines_split_key`, its parts may be split again). A sale's room charge is billed by its sale: it
 * is moved whole (`transferLines`) or its sale voided, never split.
 */
export async function splitLine(folioId: string, lineId: string, input: { toFolioId: string; amount: number; version?: number }, actor: HotelActor): Promise<FolioView> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const sourceId = idOrNotFound(folioId, "Folio not found");
  const target = idOrNotFound(lineId, "Folio line not found");
  if (!isId(input.toFolioId)) throw new ValidationError({ toFolioId: ["Pick the folio to move part of it to"] });
  const targetId = input.toFolioId.toLowerCase();
  if (sourceId === targetId) throw new ValidationError({ toFolioId: ["Another folio"] });
  if (!moneyOk(input.amount) || !(input.amount > 0)) throw new ValidationError({ amount: ["An amount above 0"] });
  try {
    const id = await withTransaction("hotel.folio.split", async (tx) => {
      const [first, second] = [sourceId, targetId].sort();
      const locked = new Map<string, HotelFolioRow>();
      for (const folio of [first!, second!]) locked.set(folio, await lockFolio(tx, folio, actor.viewer, folio === sourceId ? input.version : undefined));
      const source = locked.get(sourceId)!;
      const other = locked.get(targetId)!;
      requireOpenFolio(source);
      requireOpenFolio(other);
      if (source.locationId !== other.locationId) throw new ValidationError({ toFolioId: ["A folio of the same branch"] });
      const lines = await folioLinesOf(tx, source._id);
      const line = openLines(lines).find((entry) => entry._id === target);
      if (!line) throw new NotFoundError("Folio line not found");
      if (line.kind === "room_charge" || line.billedSaleId !== null) throw new ConflictError("A billed charge moves whole: move the line or void its sale");
      const parts = splitParts(line.amount, input.amount);
      if ("problem" in parts) throw new ValidationError({ amount: [parts.problem] });
      const actorId = actorIdOf(actor.viewer);
      await insertFolioLine(tx, {
        folioId: source._id,
        reservationId: line.reservationId ?? null,
        kind: line.kind,
        entry: "split_out",
        description: `Split: ${line.description}`.slice(0, 200),
        night: line.night ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        amount: -line.amount,
        ofLineId: line._id,
        postedBy: actorId,
      });
      for (const [folio, amount, words] of [
        [other, parts.moved, `From ${source.number}`],
        [source, parts.kept, `Rest after ${other.number}`],
      ] as const) {
        await insertFolioLine(tx, {
          folioId: folio._id,
          reservationId: line.reservationId ?? null,
          kind: line.kind,
          entry: "split_in",
          description: `${line.description} (part)`.slice(0, 200),
          night: line.night ?? null,
          quantity: 1,
          unitPrice: amount,
          amount,
          ofLineId: line._id,
          roomNightId: line.roomNightId ?? null,
          reason: words,
          postedBy: actorId,
        });
      }
      await bumpFolio(tx, source);
      await bumpFolio(tx, other);
      await audit(actor.audit, { action: "UPDATE", resource: "hotelFolio", resourceId: source._id, resourceName: source.number, metadata: { event: "split", lineId: line._id, to: other.number, moved: parts.moved, kept: parts.kept } }, { tx });
      return source._id;
    });
    return readFolio(id, actor.viewer);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "hotel_folio_lines_split_key") throw new ConflictError("This line was split meanwhile: open the folio again");
    throw error;
  }
}

/** Whether a viewer may write folios (the screens show the buttons). */
export const mayFolio = (viewer: Pick<HotelViewer, "permissions">) => {
  try {
    requireDesk(viewer, FRONT_DESK_KEYS.folio);
    return true;
  } catch {
    return false;
  }
};
