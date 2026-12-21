import { and, asc, eq, gt, gte, inArray, lt, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelGuests, hotelRatePlans, hotelReservationEvents, hotelReservationRooms, hotelReservations, hotelRoomNights, locations, type HotelHousekeepingState, type HotelMealPlan, type HotelOccupancyState, type HotelRateKind, type HotelReservationStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ValidationError } from "../../api/errors";
import { addDays, failIf, HOTEL_READERS, isDay, isId, problemsBag, requireBranch, requireHotel, shopToday, wholeIn, type HotelViewer } from "../hotel-access";
import { readHotelSettings } from "../hotel-settings";
import { datedPriceOf, datedPricesOf, pricingPlanOf } from "../rates/rate-plans";
import { planStayProblem, quoteNights } from "../rates/rate-rules";
import { branchRooms } from "../rooms/rooms";
import { freeAllNights, freeCounts, nightsOf, occupancyProblem, outOfOrderOn, type PickRoom, type TakenNights } from "./stay-rules";

/**
 * BT H1 Hotel (D-781): what is free and who sleeps where.
 *
 * - `takenNightsIn`: the active room-nights of a branch over some nights, by room, with whose they are (the booking, its
 *   room line, whether the desk assigned it). The booking and the amendment read it inside their transaction; the unique
 *   index `hotel_room_nights_room_night_key` still has the last word when two of them run at once.
 * - `releaseExpiredHolds`: a hold past its time frees its nights (the booking cancelled, `hold_expired`, its nights
 *   released). Every booking transaction runs it for its branch and nights first, so a lapsed hold never blocks a room;
 *   wave 2's job may run it for the whole shop. Readers treat a lapsed hold's nights as free already.
 * - `searchAvailability`: per room type of a branch, how many rooms are free every night of a stay, which rooms are free
 *   throughout, and what each plan the type sells for those nights would cost for the people asked.
 * - `roomCalendar`: rooms × dates for a branch: each night's booking (number, booker or guest, status, assigned or not)
 *   and the nights a room is out of order.
 */

export interface NightOwner {
  nightId: string;
  reservationId: string;
  reservationRoomId: string;
  roomTypeId: string;
  /** The desk assigned the room (or the guest asked for it): it is not moved to make room for another booking. */
  assigned: boolean;
}

export interface TakenRead {
  taken: TakenNights;
  /** `${roomId}|${night}` → whose night it is. */
  owners: Map<string, NightOwner>;
}

export const ownerKey = (roomId: string, night: string) => `${roomId}|${night}`;

/**
 * The active nights of a branch from `fromNight` up to (not including) `toNight`. `skipExpiredHolds` (readers): a hold
 * past its time counts as free. `exceptReservation`: leave out one booking's own nights (an amendment moving them).
 */
export async function takenNightsIn(
  executor: Executor,
  locationId: string,
  fromNight: string,
  toNight: string,
  options: { skipExpiredHolds?: boolean; exceptReservation?: string; now?: Date } = {},
): Promise<TakenRead> {
  const conditions = [eq(hotelRoomNights.locationId, locationId), eq(hotelRoomNights.status, "active"), gte(hotelRoomNights.night, fromNight), lt(hotelRoomNights.night, toNight)];
  if (options.exceptReservation) conditions.push(ne(hotelRoomNights.reservationId, options.exceptReservation));
  const rows = await executor
    .select({
      nightId: hotelRoomNights._id,
      roomId: hotelRoomNights.roomId,
      night: hotelRoomNights.night,
      reservationId: hotelRoomNights.reservationId,
      reservationRoomId: hotelRoomNights.reservationRoomId,
      roomTypeId: hotelRoomNights.roomTypeId,
      assigned: hotelReservationRooms.roomAssigned,
      status: hotelReservations.status,
      holdUntil: hotelReservations.holdUntil,
    })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .where(and(...conditions));
  const now = options.now ?? new Date();
  const taken: TakenNights = new Map();
  const owners = new Map<string, NightOwner>();
  for (const row of rows) {
    if (options.skipExpiredHolds && row.status === "hold" && row.holdUntil && row.holdUntil < now) continue;
    const set = taken.get(row.roomId) ?? new Set<string>();
    set.add(row.night);
    taken.set(row.roomId, set);
    owners.set(ownerKey(row.roomId, row.night), { nightId: row.nightId, reservationId: row.reservationId, reservationRoomId: row.reservationRoomId, roomTypeId: row.roomTypeId, assigned: row.assigned });
  }
  return { taken, owners };
}

/**
 * Frees the nights of holds past their time, inside the caller's transaction: the booking cancelled ("Hold expired"), its
 * nights released (`hold_expired`), an event written. Limited to a branch and nights when given; `except` leaves one
 * booking alone (the one being changed). Answers how many holds lapsed.
 */
export async function releaseExpiredHoldsIn(
  tx: Tx,
  now: Date,
  filter: { locationId?: string; fromNight?: string; toNight?: string; except?: string } = {},
): Promise<number> {
  const conditions = [eq(hotelReservations.status, "hold"), lt(hotelReservations.holdUntil, now)];
  if (filter.locationId) conditions.push(eq(hotelReservations.locationId, filter.locationId));
  if (filter.toNight) conditions.push(lt(hotelReservations.arrival, filter.toNight));
  if (filter.fromNight) conditions.push(gt(hotelReservations.departure, filter.fromNight));
  if (filter.except) conditions.push(ne(hotelReservations._id, filter.except));
  const expired = await tx.select({ id: hotelReservations._id, version: hotelReservations.version }).from(hotelReservations).where(and(...conditions)).for("update");
  if (!expired.length) return 0;
  const ids = expired.map((row) => row.id);
  for (const row of expired) {
    await tx
      .update(hotelReservations)
      .set({ status: "cancelled", cancelledAt: now, cancelReason: "Hold expired", version: row.version + 1, updatedAt: now })
      .where(eq(hotelReservations._id, row.id));
  }
  await tx
    .update(hotelRoomNights)
    .set({ status: "released", releasedAt: now, releaseReason: "hold_expired", updatedAt: now })
    .where(and(inArray(hotelRoomNights.reservationId, ids), eq(hotelRoomNights.status, "active")));
  await tx.insert(hotelReservationEvents).values(ids.map((reservationId) => ({ reservationId, kind: "hold_expired" as const, detail: {}, actorId: null })));
  return ids.length;
}

/** The whole shop's lapsed holds, in a transaction of its own (wave 2's job calls it inside `runTenant`). */
export async function releaseExpiredHolds(now: Date = new Date()): Promise<number> {
  return withTransaction("hotel.holds.release", (tx) => releaseExpiredHoldsIn(tx, now));
}

export interface AvailabilityQuery {
  locationId: string;
  arrival: string;
  departure: string;
  adults?: number;
  children?: number;
  extraBeds?: number;
  /** A company's or agent's own plans are offered when it is the booker. */
  bookerCustomerId?: string | null;
}

export interface AvailabilityPlan {
  id: string;
  name: string;
  kind: HotelRateKind;
  mealPlan: HotelMealPlan;
  isDefault: boolean;
  total: number;
  /** The total over the nights, rounded to 4 places. */
  averageNightly: number;
}

export interface AvailabilityType {
  roomType: { id: string; name: string; code: string | null; baseAdults: number; baseChildren: number; maxAdults: number; maxChildren: number; maxExtraBeds: number; imageUrls: string[] };
  roomCount: number;
  /** The fewest rooms of the type free on any night of the stay: how many may be booked by type. */
  free: number;
  perNight: Array<{ night: string; free: number }>;
  /** B17 (posify): the type's rooms out of order on some night of the stay (closed, not booked: the desk says so apart). */
  outOfOrder: number;
  /** Rooms free on every night (a room the guest may be promised). */
  /** `imageUrls`: the room's own pictures (the type's are on `roomType`). */
  freeRooms: Array<{ id: string; number: string; floor: string | null; imageUrls: string[] }>;
  /** Whether the people asked fit one room of the type. */
  fits: boolean;
  plans: AvailabilityPlan[];
}

export interface AvailabilityAnswer {
  locationId: string;
  arrival: string;
  departure: string;
  nights: string[];
  types: AvailabilityType[];
}

export async function searchAvailability(query: AvailabilityQuery, viewer: HotelViewer): Promise<AvailabilityAnswer> {
  requireHotel(viewer, HOTEL_READERS);
  const { problems, add } = problemsBag();
  if (!isId(query.locationId)) add("locationId", "Pick the branch");
  if (!isDay(query.arrival)) add("arrival", "A day as YYYY-MM-DD");
  if (!isDay(query.departure)) add("departure", "A day as YYYY-MM-DD");
  else if (isDay(query.arrival) && query.departure <= query.arrival) add("departure", "After the arrival");
  // HC lane C (D-812, L-07, L-08): a night already gone is not for sale (a room made today never counts for the night before).
  if (isDay(query.arrival) && query.arrival < (await shopToday())) add("arrival", "Not before today");
  if (query.adults !== undefined && !wholeIn(query.adults, 1, 20)) add("adults", "1 to 20 adults");
  if (query.children !== undefined && !wholeIn(query.children, 0, 20)) add("children", "0 to 20 children");
  if (query.extraBeds !== undefined && !wholeIn(query.extraBeds, 0, 10)) add("extraBeds", "0 to 10 extra beds");
  failIf(problems);
  const locationId = query.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const settings = await readHotelSettings();
  const nights = nightsOf(query.arrival, query.departure);
  if (nights.length > settings.maxStayNights) throw new ValidationError({ departure: [`At most ${settings.maxStayNights} nights`] });
  const rooms = await branchRooms(db, locationId);
  const { taken } = await takenNightsIn(db, locationId, query.arrival, query.departure, { skipExpiredHolds: true });
  const types = new Map<string, { type: (typeof rooms)[number]["type"]; rooms: Array<(typeof rooms)[number]["room"]> }>();
  for (const { room, type } of rooms) {
    if (type.status !== "active") continue;
    const entry = types.get(type._id) ?? { type, rooms: [] };
    entry.rooms.push(room);
    types.set(type._id, entry);
  }
  const typeIds = [...types.keys()];
  const plans = typeIds.length ? await db.select().from(hotelRatePlans).where(and(inArray(hotelRatePlans.roomTypeId, typeIds), eq(hotelRatePlans.status, "active"))).orderBy(asc(hotelRatePlans.name)) : [];
  const prices = await datedPricesOf(plans.map((plan) => plan._id));
  const booker = query.bookerCustomerId ? query.bookerCustomerId.toLowerCase() : null;
  const people = { adults: query.adults ?? 2, children: query.children ?? 0, extraBeds: query.extraBeds ?? 0 };
  const answer: AvailabilityType[] = [];
  for (const { type, rooms: typeRooms } of [...types.values()].sort((a, b) => a.type.sortOrder - b.type.sortOrder || a.type.name.localeCompare(b.type.name))) {
    const pick: PickRoom[] = typeRooms.map((room) => ({ id: room._id, roomTypeId: room.roomTypeId, outOfOrder: room.outOfOrder, outOfOrderFrom: room.outOfOrderFrom ?? null, outOfOrderUntil: room.outOfOrderUntil ?? null }));
    const counts = freeCounts(pick, nights, taken);
    const fits = occupancyProblem(people, type) === null;
    const typePlans = plans.filter((plan) => plan.roomTypeId === type._id && (!plan.customerId || plan.customerId === booker) && planStayProblem(pricingPlanOf(plan), nights) === null);
    answer.push({
      roomType: { id: type._id, name: type.name, code: type.code ?? null, baseAdults: type.baseAdults, baseChildren: type.baseChildren, maxAdults: type.maxAdults, maxChildren: type.maxChildren, maxExtraBeds: type.maxExtraBeds, imageUrls: type.imageUrls ?? [] },
      roomCount: typeRooms.length,
      free: counts.fewest,
      perNight: counts.perNight,
      outOfOrder: pick.filter((room) => nights.some((night) => outOfOrderOn(room, night))).length,
      freeRooms: typeRooms.filter((room) => freeAllNights(pick.find((entry) => entry.id === room._id)!, nights, taken)).map((room) => ({ id: room._id, number: room.number, floor: room.floor ?? null, imageUrls: room.imageUrls ?? [] })),
      fits,
      plans: typePlans.map((plan) => {
        const quote = quoteNights(pricingPlanOf(plan), (prices.get(plan._id) ?? []).map(datedPriceOf), nights, settings.weekendNights, { ...people, baseAdults: type.baseAdults, baseChildren: type.baseChildren });
        return { id: plan._id, name: plan.name, kind: plan.kind, mealPlan: plan.mealPlan, isDefault: plan.isDefault, total: quote.total, averageNightly: Math.round((quote.total / nights.length) * 10000) / 10000 };
      }),
    });
  }
  return { locationId, arrival: query.arrival, departure: query.departure, nights, types: answer };
}

export interface CalendarCell {
  night: string;
  reservationId: string;
  number: string;
  status: HotelReservationStatus;
  /** The primary staying guest, else the booker. */
  name: string;
  assigned: boolean;
  arrival: string;
  departure: string;
  groupName: string | null;
}

export interface CalendarRoom {
  id: string;
  number: string;
  floor: string | null;
  building: string | null;
  roomType: { id: string; name: string; code: string | null };
  occupancy: HotelOccupancyState;
  housekeeping: HotelHousekeepingState;
  outOfOrderNights: string[];
  cells: CalendarCell[];
}

export interface RoomCalendar {
  locationId: string;
  locationName: string | null;
  fromDay: string;
  days: string[];
  rooms: CalendarRoom[];
}

/** Rooms × dates of a branch, from a day for 1 to 62 days. */
export async function roomCalendar(query: { locationId: string; fromDay: string; days?: number }, viewer: HotelViewer): Promise<RoomCalendar> {
  requireHotel(viewer, HOTEL_READERS);
  const { problems, add } = problemsBag();
  if (!isId(query.locationId)) add("locationId", "Pick the branch");
  if (!isDay(query.fromDay)) add("fromDay", "A day as YYYY-MM-DD");
  if (query.days !== undefined && !wholeIn(query.days, 1, 62)) add("days", "1 to 62 days");
  failIf(problems);
  const locationId = query.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const count = query.days ?? 14;
  const days = Array.from({ length: count }, (_, index) => addDays(query.fromDay, index));
  const toNight = addDays(query.fromDay, count);
  const [location] = await db.select({ name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  const rooms = await branchRooms(db, locationId);
  const now = new Date();
  const nights = await db
    .select({
      roomId: hotelRoomNights.roomId,
      night: hotelRoomNights.night,
      reservationId: hotelReservations._id,
      number: hotelReservations.number,
      status: hotelReservations.status,
      holdUntil: hotelReservations.holdUntil,
      bookerName: hotelReservations.bookerName,
      arrival: hotelReservations.arrival,
      departure: hotelReservations.departure,
      groupName: hotelReservations.groupName,
      assigned: hotelReservationRooms.roomAssigned,
      guestName: hotelGuests.fullName,
    })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(and(eq(hotelRoomNights.locationId, locationId), eq(hotelRoomNights.status, "active"), gte(hotelRoomNights.night, query.fromDay), lt(hotelRoomNights.night, toNight)))
    .orderBy(asc(hotelRoomNights.night));
  const byRoom = new Map<string, CalendarCell[]>();
  for (const row of nights) {
    if (row.status === "hold" && row.holdUntil && row.holdUntil < now) continue;
    const cells = byRoom.get(row.roomId) ?? [];
    cells.push({ night: row.night, reservationId: row.reservationId, number: row.number, status: row.status as HotelReservationStatus, name: row.guestName ?? row.bookerName, assigned: row.assigned, arrival: row.arrival, departure: row.departure, groupName: row.groupName ?? null });
    byRoom.set(row.roomId, cells);
  }
  return {
    locationId,
    locationName: location?.name ?? null,
    fromDay: query.fromDay,
    days,
    rooms: rooms.map(({ room, type }) => ({
      id: room._id,
      number: room.number,
      floor: room.floor ?? null,
      building: room.building ?? null,
      roomType: { id: type._id, name: type.name, code: type.code ?? null },
      occupancy: room.occupancy as HotelOccupancyState,
      housekeeping: room.housekeeping as HotelHousekeepingState,
      outOfOrderNights: days.filter((day) => outOfOrderOn(room, day)),
      cells: byRoom.get(room._id) ?? [],
    })),
  };
}
