import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelDayUseSlots, hotelGuests, hotelRatePlans, hotelReservationRooms, hotelReservations, hotelRoomNights, hotelRooms, type HotelReservationRow } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { lockStay, stayEvent } from "../front-desk/stay-store";
import { bumpFolio, foliosOfReservation, guestFolioIn, insertFolioLine, prepareFolioNumber } from "../folio/folio-store";
import { addDays, clean, failIf, HOTEL_KEYS, idOrNotFound, isDay, moneyOk, requireBranch, requireHotel, round4, shopToday, textOrNull, type HotelViewer } from "../hotel-access";
import { setRoomState } from "../rooms/rooms";
import { dayRateOf, dayUseClash, dayUseProblems } from "./day-use-rules";
import { outOfOrderOn } from "./stay-rules";

/**
 * BT Wave 3 Lane H6 (D-790): a day-use stay. Booked for one room and one day (`stay_kind = 'day_use'`, arrival = departure, 0
 * nights, `hotel.reserve`), priced at the rate plan's day rate (`hotel_rate_plans.day_rate`, set under `hotel.setup`), held
 * by a day-use slot (`hotel_day_use_slots_room_day_key`: one per room and day, so two bookings at once make one, the other
 * 409). It holds no room night (see day-use-rules.ts): refused only over a stay sleeping in the room across the day, an
 * out-of-order day, or another day use. Confirmed at once (the reservation number HR-…, as any booking).
 *
 * The front desk (`hotel.front_desk`) checks it in on the day: the primary guest registered with an identity document when
 * named, the room not out of order or occupied; the guest folio opened and the day rate posted on it once (an extra; the slot
 * keeps the line); the room `occupied`. The folio is billed and settled as any (folio-billing.ts); check-out once every folio
 * is closed: the room vacant and dirty (the turnover task). Cancelled with a reason or marked a no-show (the night audit's
 * rule) before check-in, the slot is freed.
 */

const NUMBER = { kind: "hotel-reservation", prefix: "HR-", seedFrom: { column: hotelReservations.number } } as const;
const SLOT_KEY = "hotel_day_use_slots_room_day_key";

export interface DayUseInput {
  locationId: string;
  roomId: string;
  day: string;
  ratePlanId: string;
  bookerCustomerId?: string | null;
  bookerName?: string | null;
  bookerPhone?: string | null;
  adults?: number;
  children?: number;
  guestId?: string | null;
  note?: string | null;
}

export interface DayUseView {
  id: string;
  number: string;
  locationId: string;
  day: string;
  status: HotelReservationRow["status"];
  roomId: string;
  roomNumber: string;
  bookerName: string;
  bookerPhone: string | null;
  dayRate: number;
  slot: "active" | "released";
  dayRatePosted: boolean;
  version: number;
}

/** The day uses of a branch on a day (any hotel reader). */
export async function dayUsesOn(query: { locationId: string; day?: string }, viewer: HotelViewer): Promise<DayUseView[]> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const branch = idOrNotFound(query.locationId, "Not found");
  requireBranch(viewer, branch);
  const day = query.day && isDay(query.day) ? query.day : await shopToday();
  const rows = await db
    .select({ reservation: hotelReservations, slot: hotelDayUseSlots, number: hotelRooms.number, line: hotelReservationRooms.lineTotal })
    .from(hotelDayUseSlots)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelDayUseSlots.reservationId))
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelDayUseSlots.roomId))
    .leftJoin(hotelReservationRooms, eq(hotelReservationRooms.reservationId, hotelReservations._id))
    .where(and(eq(hotelDayUseSlots.locationId, branch), eq(hotelDayUseSlots.day, day)))
    .orderBy(asc(hotelRooms.number));
  return rows.map(({ reservation, slot, number, line }) => viewOf(reservation, slot, number, Number(line ?? 0)));
}

function viewOf(reservation: HotelReservationRow, slot: typeof hotelDayUseSlots.$inferSelect, roomNumber: string, dayRate: number): DayUseView {
  return {
    id: reservation._id,
    number: reservation.number,
    locationId: reservation.locationId,
    day: reservation.arrival,
    status: reservation.status,
    roomId: String(slot.roomId),
    roomNumber,
    bookerName: reservation.bookerName,
    bookerPhone: reservation.bookerPhone ?? null,
    dayRate: round4(dayRate),
    slot: slot.status,
    dayRatePosted: slot.folioLineId !== null,
    version: reservation.version,
  };
}

/** One day use (any hotel reader). */
export async function readDayUse(id: string, viewer: HotelViewer): Promise<DayUseView> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const reservationId = idOrNotFound(id, "Booking not found");
  const [row] = await db
    .select({ reservation: hotelReservations, slot: hotelDayUseSlots, number: hotelRooms.number, line: hotelReservationRooms.lineTotal })
    .from(hotelDayUseSlots)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelDayUseSlots.reservationId))
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelDayUseSlots.roomId))
    .leftJoin(hotelReservationRooms, eq(hotelReservationRooms.reservationId, hotelReservations._id))
    .where(eq(hotelDayUseSlots.reservationId, reservationId))
    .limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.reservation.locationId)) throw new NotFoundError("Booking not found");
  return viewOf(row.reservation, row.slot, row.number, Number(row.line ?? 0));
}

/** Books a room for a day (see the module comment). Answers the day use, confirmed. */
export async function createDayUse(input: DayUseInput, viewer: HotelViewer): Promise<DayUseView> {
  requireHotel(viewer, HOTEL_KEYS.reserve);
  const today = await shopToday();
  failIf(dayUseProblems(input, today));
  const locationId = input.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const roomId = input.roomId.toLowerCase();
  const day = input.day;
  await prepareDocumentNumber(NUMBER);
  const actorId = actorIdOf(viewer);
  let roomNumber = "";
  try {
    const id = await withTransaction("hotel.dayUse.create", async (tx) => {
      const [room] = await tx.select().from(hotelRooms).where(eq(hotelRooms._id, roomId)).limit(1);
      if (!room || room.locationId !== locationId || room.status !== "active") throw new ValidationError({ roomId: ["This room is not one of the branch's rooms"] });
      roomNumber = room.number;
      if (outOfOrderOn(room, day)) throw new ConflictError(`Room ${room.number} is out of order on ${day}`);
      const [plan] = await tx.select().from(hotelRatePlans).where(eq(hotelRatePlans._id, input.ratePlanId.toLowerCase())).limit(1);
      if (!plan) throw new ValidationError({ ratePlanId: ["Rate plan not found"] });
      const rate = dayRateOf({ dayRate: plan.dayRate ?? null, status: plan.status, roomTypeId: plan.roomTypeId }, room.roomTypeId);
      if ("problem" in rate) throw new ValidationError({ ratePlanId: [rate.problem] });
      const nights = await tx
        .select({ night: hotelRoomNights.night, reservationId: hotelRoomNights.reservationId })
        .from(hotelRoomNights)
        .where(and(eq(hotelRoomNights.roomId, roomId), eq(hotelRoomNights.status, "active"), inArray(hotelRoomNights.night, [addDays(day, -1), day])));
      const before = nights.find((night) => night.night === addDays(day, -1))?.reservationId ?? null;
      const of = nights.find((night) => night.night === day)?.reservationId ?? null;
      if (dayUseClash(before ? String(before) : null, of ? String(of) : null)) throw new ConflictError(`Room ${room.number} has a guest staying over on ${day}`);
      const booker = await bookerIn(tx, input);
      const guestId = input.guestId ? input.guestId.toLowerCase() : null;
      if (guestId) {
        const [guest] = await tx.select({ id: hotelGuests._id, status: hotelGuests.status }).from(hotelGuests).where(eq(hotelGuests._id, guestId)).limit(1);
        if (!guest || guest.status !== "active") throw new ValidationError({ guestId: ["Not a registered guest"] });
      }
      const reservationId = newId();
      const number = await nextDocumentNumber({ ...NUMBER, tx });
      const now = new Date();
      await tx.insert(hotelReservations).values({
        _id: reservationId,
        number,
        locationId,
        status: "confirmed",
        source: "walk_in",
        bookerCustomerId: booker.customerId,
        bookerName: booker.name,
        bookerPhone: booker.phone,
        arrival: day,
        departure: day,
        nights: 0,
        adults: input.adults ?? 1,
        children: input.children ?? 0,
        roomCount: 1,
        roomTotal: rate.rate,
        confirmedAt: now,
        note: textOrNull(input.note),
        createdBy: actorId,
        stayKind: "day_use",
      });
      await tx.insert(hotelReservationRooms).values({
        _id: newId(),
        reservationId,
        roomTypeId: room.roomTypeId,
        ratePlanId: plan._id,
        mealPlan: plan.mealPlan,
        adults: input.adults ?? 1,
        children: input.children ?? 0,
        roomPinned: true,
        roomAssigned: true,
        guestId,
        lineTotal: rate.rate,
      });
      await tx.insert(hotelDayUseSlots).values({ _id: newId(), reservationId, roomId, locationId, day });
      await stayEvent(tx, reservationId, "created", viewer, { dayUse: true, room: room.number, day, dayRate: rate.rate });
      await audit({ userId: viewer.userId }, { action: "CREATE", resource: "hotelStay", resourceId: reservationId, resourceName: number, metadata: { event: "day_use", room: room.number, day, dayRate: rate.rate } }, { tx });
      return reservationId;
    });
    return readDayUse(id, viewer);
  } catch (error) {
    if (uniqueViolationConstraint(error) === SLOT_KEY) throw new ConflictError(`Room ${roomNumber} is taken for day use on ${day}`);
    throw error;
  }
}

async function bookerIn(tx: Tx, input: DayUseInput): Promise<{ customerId: string | null; name: string; phone: string | null }> {
  const customerId = input.bookerCustomerId ? input.bookerCustomerId.toLowerCase() : null;
  if (!customerId) return { customerId: null, name: clean(input.bookerName), phone: textOrNull(input.bookerPhone) };
  const [customer] = await tx.select({ name: customers.name, phone: customers.phone }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new ValidationError({ bookerCustomerId: ["Customer not found"] });
  return { customerId, name: clean(input.bookerName) || customer.name, phone: textOrNull(input.bookerPhone) ?? customer.phone ?? null };
}

async function lockDayUse(tx: Tx, id: string, viewer: HotelViewer, version?: number) {
  const row = await lockStay(tx, id, viewer, version);
  if (row.stayKind !== "day_use") throw new ConflictError("This booking is an overnight stay: use the front desk's check-in");
  const [slot] = await tx.select().from(hotelDayUseSlots).where(eq(hotelDayUseSlots.reservationId, row._id)).limit(1).for("update");
  if (!slot) throw new NotFoundError("Booking not found");
  return { row, slot };
}

/** Checks a day use in on its day (see the module comment). */
export async function checkInDayUse(id: string, input: { version?: number; acceptDirty?: boolean }, actor: HotelActor): Promise<DayUseView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  const today = await shopToday();
  await prepareFolioNumber();
  const actorId = actorIdOf(viewer);
  const done = await withTransaction("hotel.dayUse.checkIn", async (tx) => {
    const { row, slot } = await lockDayUse(tx, id, viewer, input.version);
    if (row.status === "in_house") throw new ConflictError("The guest is checked in already");
    if (row.status !== "confirmed") throw new ConflictError(`This booking is ${row.status.replace("_", " ")}`);
    if (row.arrival !== today) throw new ConflictError(`This day use is on ${row.arrival}`);
    const [room] = await tx.select().from(hotelRooms).where(eq(hotelRooms._id, slot.roomId)).limit(1);
    if (!room) throw new NotFoundError("Room not found");
    if (outOfOrderOn(room, today)) throw new ConflictError(`Room ${room.number} is out of order`);
    if (room.occupancy === "occupied") throw new ConflictError(`Room ${room.number} is still occupied`);
    if (room.housekeeping === "dirty" && input.acceptDirty !== true) throw new ValidationError({ acceptDirty: [`Room ${room.number} is not cleaned yet`] });
    const [line] = await tx.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, row._id)).limit(1);
    if (line?.guestId) {
      const [guest] = await tx.select({ idNumber: hotelGuests.idNumber, status: hotelGuests.status }).from(hotelGuests).where(eq(hotelGuests._id, line.guestId)).limit(1);
      if (!guest || guest.status !== "active" || !guest.idNumber) throw new ValidationError({ guests: [`Room ${room.number} needs its guest registered with an identity document`] });
    }
    const folio = await guestFolioIn(tx, row, actorId);
    const amount = round4(Number(line?.lineTotal ?? 0));
    if (slot.folioLineId === null && amount > 0) {
      const lineId = await insertFolioLine(tx, { folioId: folio._id, reservationId: row._id, kind: "extra", description: `Day use · Room ${room.number} · ${row.arrival}`, night: row.arrival, quantity: 1, unitPrice: amount, amount, postedBy: actorId });
      await tx.update(hotelDayUseSlots).set({ folioLineId: lineId, updatedAt: new Date() }).where(eq(hotelDayUseSlots._id, slot._id));
    }
    await bumpFolio(tx, folio);
    const now = new Date();
    await tx.update(hotelReservations).set({ status: "in_house", checkedInAt: now, checkedInBy: actorId, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await stayEvent(tx, row._id, "checked_in", viewer, { dayUse: true, folio: folio.number, dayRate: amount });
    await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: row._id, resourceName: row.number, metadata: { event: "checked_in", dayUse: true, folio: folio.number } }, { tx });
    return { reservationId: row._id, roomId: room._id, roomNumber: room.number };
  });
  try {
    await setRoomState(done.roomId, { occupancy: "occupied" }, viewer);
  } catch (error) {
    console.error(`[hotel] room ${done.roomNumber} was not marked occupied at a day use's check-in:`, error);
  }
  return readDayUse(done.reservationId, viewer);
}

/** Checks a day use out once every folio of it is closed: the room vacant and dirty. */
export async function checkOutDayUse(id: string, input: { version?: number }, actor: HotelActor): Promise<DayUseView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  const actorId = actorIdOf(viewer);
  const done = await withTransaction("hotel.dayUse.checkOut", async (tx) => {
    const { row, slot } = await lockDayUse(tx, id, viewer, input.version);
    if (row.status !== "in_house") throw new ConflictError("Only an in-house guest is checked out");
    const open = (await foliosOfReservation(tx, row._id)).filter((folio) => folio.status !== "closed");
    if (open.length) throw new ConflictError(`Settle folio ${open.map((folio) => folio.number).join(", ")} first`);
    const now = new Date();
    await tx.update(hotelReservations).set({ status: "checked_out", checkedOutAt: now, checkedOutBy: actorId, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await stayEvent(tx, row._id, "checked_out", viewer, { dayUse: true });
    await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: row._id, resourceName: row.number, metadata: { event: "checked_out", dayUse: true } }, { tx });
    return { reservationId: row._id, roomId: String(slot.roomId) };
  });
  try {
    await setRoomState(done.roomId, { occupancy: "vacant", housekeeping: "dirty" }, viewer);
  } catch (error) {
    console.error(`[hotel] a day use's room was not set vacant and dirty at check-out:`, error);
  }
  return readDayUse(done.reservationId, viewer);
}

/** Inside a transaction: frees a day use's slot (cancelled, no-show). */
export async function releaseDayUseSlotIn(tx: Tx, reservationId: string): Promise<void> {
  const now = new Date();
  await tx.update(hotelDayUseSlots).set({ status: "released", releasedAt: now, updatedAt: now }).where(and(eq(hotelDayUseSlots.reservationId, reservationId), eq(hotelDayUseSlots.status, "active")));
}

/** Cancels a day use before check-in, with a reason; the slot is freed. */
export async function cancelDayUse(id: string, input: { reason: string; version?: number }, viewer: HotelViewer): Promise<DayUseView> {
  requireHotel(viewer, HOTEL_KEYS.reserve);
  const reason = clean(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say why the booking is cancelled"] });
  if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });
  const reservationId = await withTransaction("hotel.dayUse.cancel", async (tx) => {
    const { row } = await lockDayUse(tx, id, viewer, input.version);
    if (row.status !== "confirmed") throw new ConflictError(`This booking is ${row.status.replace("_", " ")}`);
    const now = new Date();
    await tx.update(hotelReservations).set({ status: "cancelled", cancelledAt: now, cancelledBy: actorIdOf(viewer), cancelReason: reason, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await releaseDayUseSlotIn(tx, row._id);
    await stayEvent(tx, row._id, "cancelled", viewer, { dayUse: true, reason });
    return row._id;
  });
  return readDayUse(reservationId, viewer);
}

/** The night audit's no-show of a day use not checked in on its day (inside its own transaction); the slot is freed. */
export async function markDayUseNoShow(id: string, viewer: HotelViewer): Promise<boolean> {
  return withTransaction("hotel.dayUse.noShow", async (tx) => {
    const { row } = await lockDayUse(tx, id, viewer);
    if (row.status !== "confirmed") return false;
    const now = new Date();
    await tx.update(hotelReservations).set({ status: "no_show", noShowAt: now, noShowBy: actorIdOf(viewer), version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await releaseDayUseSlotIn(tx, row._id);
    await stayEvent(tx, row._id, "no_show", viewer, { dayUse: true, by: "night_audit" });
    return true;
  });
}

/** Sets or clears a rate plan's day rate (`hotel.setup`). Answers the plan's id and its day rate. */
export async function setDayRate(planId: string, input: { dayRate: number | null }, viewer: HotelViewer): Promise<{ id: string; dayRate: number | null }> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  const id = idOrNotFound(planId, "Rate plan not found");
  if (input.dayRate !== null && (!moneyOk(input.dayRate) || input.dayRate < 0)) throw new ValidationError({ dayRate: ["An amount of 0 or more, or none"] });
  const [plan] = await db.select({ id: hotelRatePlans._id }).from(hotelRatePlans).where(eq(hotelRatePlans._id, id)).limit(1);
  if (!plan) throw new NotFoundError("Rate plan not found");
  await db.update(hotelRatePlans).set({ dayRate: input.dayRate === null ? null : round4(input.dayRate), updatedAt: new Date() }).where(eq(hotelRatePlans._id, id));
  return { id, dayRate: input.dayRate === null ? null : round4(input.dayRate) };
}

/** The active rate plans that sell day use, with their day rates (any hotel reader). */
export async function dayRatesOf(viewer: HotelViewer): Promise<Array<{ ratePlanId: string; roomTypeId: string; name: string; dayRate: number }>> {
  requireHotel(viewer, [HOTEL_KEYS.view, HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  const rows = await db
    .select({ id: hotelRatePlans._id, roomTypeId: hotelRatePlans.roomTypeId, name: hotelRatePlans.name, dayRate: hotelRatePlans.dayRate })
    .from(hotelRatePlans)
    .where(and(eq(hotelRatePlans.status, "active"), isNotNull(hotelRatePlans.dayRate)))
    .orderBy(asc(hotelRatePlans.name))
    .limit(500);
  return rows.map((row) => ({ ratePlanId: String(row.id), roomTypeId: String(row.roomTypeId), name: row.name, dayRate: round4(Number(row.dayRate ?? 0)) }));
}
