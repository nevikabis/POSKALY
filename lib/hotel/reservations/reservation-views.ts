import { and, asc, desc, eq, gt, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelGuests,
  hotelRatePlans,
  hotelReservationEvents,
  hotelReservationGuests,
  hotelReservationRooms,
  hotelReservations,
  hotelRoomNights,
  hotelRooms,
  hotelRoomTypes,
  locations,
  type HotelEventKind,
  type HotelGuestKind,
  type HotelMealPlan,
  type HotelPriceSource,
  type HotelRateKind,
  type HotelReservationRow,
  type HotelReservationSource,
  type HotelReservationStatus,
} from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError } from "../../api/errors";
import { likeContains } from "../../api/validate";
import { clean, HOTEL_READERS, idOrNotFound, isDay, requireHotel, type HotelViewer } from "../hotel-access";

/**
 * BT H1 Hotel (D-781): a booking as the desk reads it (header, rooms with their nights and posted rates, staying guests,
 * events) and the bookings list (by branch, nights, status, a word: number, booker, phone, group). Another branch's booking
 * is 404; a hold past its time reads `holdExpired` until a booking transaction frees it.
 */

export interface ReservationNightView {
  id: string;
  night: string;
  room: { id: string; number: string };
  priceSource: HotelPriceSource;
  rate: number;
  extraAdults: number;
  extraChildren: number;
  extraBeds: number;
  amount: number;
}

export interface ReservationRoomView {
  id: string;
  roomType: { id: string; name: string; code: string | null };
  ratePlan: { id: string; name: string; kind: HotelRateKind } | null;
  mealPlan: HotelMealPlan;
  adults: number;
  children: number;
  extraBeds: number;
  roomPinned: boolean;
  roomAssigned: boolean;
  nightlyRateOverride: number | null;
  status: "active" | "cancelled";
  lineTotal: number;
  /** The room when the desk assigned one and every night is in it; null while booked by type. */
  room: { id: string; number: string } | null;
  guest: { id: string; fullName: string } | null;
  nights: ReservationNightView[];
}

export interface ReservationGuestView {
  id: string;
  guestId: string;
  fullName: string;
  phone: string | null;
  vip: boolean;
  kind: HotelGuestKind;
  isPrimary: boolean;
  reservationRoomId: string | null;
}

export interface ReservationEventView {
  kind: HotelEventKind;
  at: string;
  actorId: string | null;
  detail: Record<string, unknown>;
}

export interface ReservationSummary {
  id: string;
  number: string;
  locationId: string;
  status: HotelReservationStatus;
  holdUntil: string | null;
  holdExpired: boolean;
  source: HotelReservationSource;
  sourceRef: string | null;
  /** BT H4 (D-788): the travel agent, company or OTA. */
  agentId: string | null;
  booker: { customerId: string | null; name: string; phone: string | null; email: string | null };
  groupName: string | null;
  arrival: string;
  departure: string;
  nights: number;
  adults: number;
  children: number;
  roomCount: number;
  roomTotal: number;
  version: number;
  createdAt: string;
}

export interface ReservationView extends ReservationSummary {
  locationName: string | null;
  specialRequests: string | null;
  note: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  noShowAt: string | null;
  /** BT H2 (D-784): the front desk's stamps. */
  checkedInAt: string | null;
  checkedOutAt: string | null;
  rooms: ReservationRoomView[];
  guests: ReservationGuestView[];
  events: ReservationEventView[];
}

export function summaryOf(row: HotelReservationRow, now: Date = new Date()): ReservationSummary {
  return {
    id: row._id,
    number: row.number,
    locationId: row.locationId,
    status: row.status,
    holdUntil: row.holdUntil ? row.holdUntil.toISOString() : null,
    holdExpired: row.status === "hold" && Boolean(row.holdUntil && row.holdUntil < now),
    source: row.source,
    sourceRef: row.sourceRef ?? null,
    agentId: row.agentId ?? null,
    booker: { customerId: row.bookerCustomerId ?? null, name: row.bookerName, phone: row.bookerPhone ?? null, email: row.bookerEmail ?? null },
    groupName: row.groupName ?? null,
    arrival: row.arrival,
    departure: row.departure,
    nights: row.nights,
    adults: row.adults,
    children: row.children,
    roomCount: row.roomCount,
    roomTotal: row.roomTotal,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

/** One booking, whole (no permission check: the callers made theirs). Internal. */
export async function reservationViewOf(reservationId: string): Promise<ReservationView | null> {
  const [row] = await db.select({ reservation: hotelReservations, locationName: locations.name }).from(hotelReservations).leftJoin(locations, eq(locations._id, hotelReservations.locationId)).where(eq(hotelReservations._id, reservationId)).limit(1);
  if (!row) return null;
  const lines = await db
    .select({ line: hotelReservationRooms, type: hotelRoomTypes, plan: hotelRatePlans, guest: hotelGuests })
    .from(hotelReservationRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelReservationRooms.roomTypeId))
    .leftJoin(hotelRatePlans, eq(hotelRatePlans._id, hotelReservationRooms.ratePlanId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(eq(hotelReservationRooms.reservationId, reservationId))
    .orderBy(asc(hotelReservationRooms.sortOrder), asc(hotelReservationRooms.createdAt));
  const nights = await db
    .select({ night: hotelRoomNights, roomNumber: hotelRooms.number })
    .from(hotelRoomNights)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
    .where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active")))
    .orderBy(asc(hotelRoomNights.night));
  const guests = await db
    .select({ link: hotelReservationGuests, guest: hotelGuests })
    .from(hotelReservationGuests)
    .innerJoin(hotelGuests, eq(hotelGuests._id, hotelReservationGuests.guestId))
    .where(and(eq(hotelReservationGuests.reservationId, reservationId), eq(hotelReservationGuests.status, "active")))
    .orderBy(desc(hotelReservationGuests.isPrimary), asc(hotelReservationGuests.createdAt));
  const events = await db.select().from(hotelReservationEvents).where(eq(hotelReservationEvents.reservationId, reservationId)).orderBy(asc(hotelReservationEvents.createdAt), asc(hotelReservationEvents._id));
  const rooms: ReservationRoomView[] = lines.map(({ line, type, plan, guest }) => {
    const own = nights.filter((entry) => entry.night.reservationRoomId === line._id);
    const roomIds = new Set(own.map((entry) => entry.night.roomId));
    const single = own.length > 0 && roomIds.size === 1 ? own[0]! : null;
    return {
      id: line._id,
      roomType: { id: type._id, name: type.name, code: type.code ?? null },
      ratePlan: plan ? { id: plan._id, name: plan.name, kind: plan.kind } : null,
      mealPlan: line.mealPlan,
      adults: line.adults,
      children: line.children,
      extraBeds: line.extraBeds,
      roomPinned: line.roomPinned,
      roomAssigned: line.roomAssigned,
      nightlyRateOverride: line.nightlyRateOverride ?? null,
      status: line.status,
      lineTotal: line.lineTotal,
      room: line.roomAssigned && single ? { id: single.night.roomId, number: single.roomNumber } : null,
      guest: guest ? { id: guest._id, fullName: guest.fullName } : null,
      nights: own.map(({ night, roomNumber }) => ({
        id: night._id,
        night: night.night,
        room: { id: night.roomId, number: roomNumber },
        priceSource: night.priceSource,
        rate: night.rate,
        extraAdults: night.extraAdults,
        extraChildren: night.extraChildren,
        extraBeds: night.extraBeds,
        amount: night.amount,
      })),
    };
  });
  const reservation = row.reservation;
  return {
    ...summaryOf(reservation),
    locationName: row.locationName ?? null,
    specialRequests: reservation.specialRequests ?? null,
    note: reservation.note ?? null,
    confirmedAt: reservation.confirmedAt ? reservation.confirmedAt.toISOString() : null,
    cancelledAt: reservation.cancelledAt ? reservation.cancelledAt.toISOString() : null,
    cancelReason: reservation.cancelReason ?? null,
    noShowAt: reservation.noShowAt ? reservation.noShowAt.toISOString() : null,
    checkedInAt: reservation.checkedInAt ? reservation.checkedInAt.toISOString() : null,
    checkedOutAt: reservation.checkedOutAt ? reservation.checkedOutAt.toISOString() : null,
    rooms,
    guests: guests.map(({ link, guest }) => ({ id: link._id, guestId: guest._id, fullName: guest.fullName, phone: guest.phone ?? null, vip: guest.vip, kind: link.kind, isPrimary: link.isPrimary, reservationRoomId: link.reservationRoomId ?? null })),
    events: events.map((event) => ({ kind: event.kind, at: event.createdAt.toISOString(), actorId: event.actorId ?? null, detail: event.detail ?? {} })),
  };
}

export async function readReservation(id: string, viewer: HotelViewer): Promise<ReservationView> {
  requireHotel(viewer, HOTEL_READERS);
  const view = await reservationViewOf(idOrNotFound(id, "Booking not found"));
  if (!view || !canAccessLocation(viewer.scope, view.locationId)) throw new NotFoundError("Booking not found");
  return view;
}

export interface ReservationQuery {
  locationId?: string;
  /** Bookings with a night on or after this day… */
  fromDay?: string;
  /** …and before this one. */
  toDay?: string;
  /** Arriving on this day. */
  arrivalDay?: string;
  status?: HotelReservationStatus;
  q?: string;
}

/** Bookings, arrival first, at most 200. */
export async function findReservations(query: ReservationQuery, viewer: HotelViewer): Promise<ReservationSummary[]> {
  requireHotel(viewer, HOTEL_READERS);
  const conditions: SQL[] = [];
  if (query.locationId) conditions.push(eq(hotelReservations.locationId, query.locationId.toLowerCase()));
  if (query.fromDay && isDay(query.fromDay)) conditions.push(gt(hotelReservations.departure, query.fromDay));
  if (query.toDay && isDay(query.toDay)) conditions.push(lt(hotelReservations.arrival, query.toDay));
  if (query.arrivalDay && isDay(query.arrivalDay)) conditions.push(eq(hotelReservations.arrival, query.arrivalDay));
  if (query.status) conditions.push(eq(hotelReservations.status, query.status));
  // BT H2 (D-784): the open bookings include the guests in the house.
  else conditions.push(inArray(hotelReservations.status, ["hold", "confirmed", "in_house"]));
  const q = clean(query.q);
  if (q) {
    const like = likeContains(q);
    conditions.push(or(ilike(hotelReservations.number, like), ilike(hotelReservations.bookerName, like), ilike(hotelReservations.bookerPhone, like), ilike(hotelReservations.groupName, like), ilike(hotelReservations.sourceRef, like))!);
  }
  const rows = await db
    .select()
    .from(hotelReservations)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(hotelReservations.arrival), asc(hotelReservations.number))
    .limit(200);
  const now = new Date();
  return rows.filter((row) => canAccessLocation(viewer.scope, row.locationId)).map((row) => summaryOf(row, now));
}
