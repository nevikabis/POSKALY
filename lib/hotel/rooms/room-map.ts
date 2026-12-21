import { and, asc, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelDayUseSlots,
  hotelDeposits,
  hotelFolioLines,
  hotelFolios,
  hotelGuests,
  hotelMoneyEvents,
  hotelReservationRooms,
  hotelReservations,
  hotelRoomNights,
  hotelRooms,
  type HotelFolioRow,
  type HotelHousekeepingState,
  type HotelOccupancyState,
  type HotelStayKind,
} from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { folioMoneyFrom } from "../folio/folio-store";
import { folioTotals } from "../folio/folio-rules";
import { FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { failIf, HOTEL_KEYS, isId, problemsBag, requireBranch, requireHotel, shopToday, shownPictures, wholeIn, type HotelViewer } from "../hotel-access";
import { outOfOrderOn } from "../reservations/stay-rules";
import { compareFloors, compareNatural, floorKey, roomMapState, type FloorName, type RoomMapState } from "./room-map-rules";
import { branchRooms } from "./rooms";

/**
 * D-820 (POS-097): a branch's rooms as they stand, floor by floor, for the room map of the back office and of the hotel's till.
 *
 * - **Read** (`readRoomMap`): the shop's day, the floors in their order and every active room with its type, its place on the
 *   map (null: not placed, the screen lays it out), its one state (`roomMapState`), the stay in it, the booking still to arrive
 *   in it tonight, and, for a member who may open folios, the bill of the stay and what is still unpaid on it. Whoever reads the
 *   front desk reads it. One query per kind of fact, whatever the number of rooms.
 * - **Save** (`saveRoomLayout`, `hotel.setup`): the places of the branch's rooms, in one transaction, in the activity log.
 *
 * A floor is the rooms' own building and floor: there is no floor record.
 */

/** A room's place on its floor, in grid units. */
export interface RoomPlace {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoomMapFolio {
  id: string;
  number: string;
  status: "open" | "billed";
  /** What is still unpaid (below 0: owed back). */
  balance: number;
}

export interface RoomMapBooking {
  reservationId: string;
  number: string;
  /** The booking's version, for the next change. */
  version: number;
  lineId: string;
  /** The room's primary guest, else who booked. */
  guest: string;
  arrival: string;
  departure: string;
  stayKind: HotelStayKind;
}

export interface RoomMapRoom {
  id: string;
  number: string;
  floorKey: string;
  roomType: { id: string; name: string; code: string | null };
  /** POS-146: its own pictures, then its type's. */
  imageUrls: string[];
  maxAdults: number;
  place: RoomPlace | null;
  state: RoomMapState;
  occupancy: HotelOccupancyState;
  housekeeping: HotelHousekeepingState;
  /** Set while the room is out of order today; `untilDay`: the day it is back. */
  outOfOrder: { reason: string | null; fromDay: string | null; untilDay: string | null } | null;
  /** The guests in the room now. `folio`: null without `hotel.folio`, or when every bill of the stay is closed. */
  stay: (RoomMapBooking & { folio: RoomMapFolio | null }) | null;
  /** The booking still to arrive that has the room tonight (or today, for a day use); `hold`: not confirmed yet. */
  arrival: (RoomMapBooking & { hold: boolean }) | null;
}

export interface RoomMapFloor extends FloorName {
  key: string;
}

export interface RoomMap {
  locationId: string;
  today: string;
  floors: RoomMapFloor[];
  rooms: RoomMapRoom[];
}

const bookingColumns = {
  reservationId: hotelReservations._id,
  number: hotelReservations.number,
  version: hotelReservations.version,
  status: hotelReservations.status,
  holdUntil: hotelReservations.holdUntil,
  bookerName: hotelReservations.bookerName,
  arrival: hotelReservations.arrival,
  departure: hotelReservations.departure,
  stayKind: hotelReservations.stayKind,
  lineId: hotelReservationRooms._id,
  guest: hotelGuests.fullName,
};

/** The room each staying room of the house sleeps in: its night of today, else its latest before, else its first (as `roomsByLine`). */
async function staysInHouse(locationId: string, today: string) {
  return db
    .selectDistinctOn([hotelRoomNights.reservationRoomId], { roomId: hotelRoomNights.roomId, ...bookingColumns })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(and(eq(hotelReservations.locationId, locationId), eq(hotelReservations.status, "in_house"), eq(hotelReservationRooms.status, "active"), eq(hotelRoomNights.status, "active")))
    .orderBy(asc(hotelRoomNights.reservationRoomId), sql`${hotelRoomNights.night} > ${today}`, sql`abs(${hotelRoomNights.night} - ${today}::date)`);
}

/** The bookings still to arrive that have a room tonight: assigned by the desk (a booking by type keeps no room of its own yet). */
async function arrivalsTonight(locationId: string, today: string) {
  return db
    .select({ roomId: hotelRoomNights.roomId, ...bookingColumns })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(
      and(
        eq(hotelRoomNights.locationId, locationId),
        eq(hotelRoomNights.night, today),
        eq(hotelRoomNights.status, "active"),
        inArray(hotelReservations.status, ["hold", "confirmed"]),
        lte(hotelReservations.arrival, today),
        gt(hotelReservations.departure, today),
        eq(hotelReservationRooms.status, "active"),
        eq(hotelReservationRooms.roomAssigned, true),
      ),
    );
}

/** The day uses that have a room today, arrived or still to arrive (they hold a slot, not a night). */
async function dayUsesToday(locationId: string, today: string) {
  return db
    .select({ roomId: hotelDayUseSlots.roomId, ...bookingColumns })
    .from(hotelDayUseSlots)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelDayUseSlots.reservationId))
    .innerJoin(hotelReservationRooms, and(eq(hotelReservationRooms.reservationId, hotelReservations._id), eq(hotelReservationRooms.status, "active")))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(and(eq(hotelDayUseSlots.locationId, locationId), eq(hotelDayUseSlots.status, "active"), or(and(eq(hotelDayUseSlots.day, today), eq(hotelReservations.status, "confirmed")), and(lte(hotelDayUseSlots.day, today), eq(hotelReservations.status, "in_house")))))
    .orderBy(desc(hotelDayUseSlots.day));
}

type BookingRow = Awaited<ReturnType<typeof arrivalsTonight>>[number];

const bookingOf = (row: BookingRow): RoomMapBooking => ({
  reservationId: row.reservationId,
  number: row.number,
  version: row.version,
  lineId: row.lineId,
  guest: row.guest ?? row.bookerName,
  arrival: row.arrival,
  departure: row.departure,
  stayKind: row.stayKind,
});

/**
 * The bill each staying room is settled on: the room's own folio, else the booking's guest folio, while it is not closed; with
 * what is still unpaid on it (`folioTotals`). By reservation room line.
 */
async function foliosOfStays(stays: readonly BookingRow[]): Promise<Map<string, RoomMapFolio>> {
  const out = new Map<string, RoomMapFolio>();
  if (!stays.length) return out;
  const folios = await db
    .select()
    .from(hotelFolios)
    .where(and(inArray(hotelFolios.reservationId, [...new Set(stays.map((stay) => stay.reservationId))]), inArray(hotelFolios.kind, ["guest", "room"]), inArray(hotelFolios.status, ["open", "billed"])));
  const chosen = new Map<string, HotelFolioRow>();
  for (const stay of stays) {
    const own = folios.filter((folio) => folio.reservationId === stay.reservationId);
    const folio = own.find((entry) => entry.kind === "room" && entry.reservationRoomId === stay.lineId) ?? own.find((entry) => entry.kind === "guest");
    if (folio) chosen.set(stay.lineId, folio);
  }
  const ids = [...new Set([...chosen.values()].map((folio) => folio._id))];
  if (!ids.length) return out;
  const [lines, events, deposits] = await Promise.all([
    db.select().from(hotelFolioLines).where(inArray(hotelFolioLines.folioId, ids)).orderBy(asc(hotelFolioLines.createdAt), asc(hotelFolioLines._id)),
    db.select({ folioId: hotelMoneyEvents.folioId, kind: hotelMoneyEvents.kind, amount: hotelMoneyEvents.amount }).from(hotelMoneyEvents).where(inArray(hotelMoneyEvents.folioId, ids)),
    db.select({ folioId: hotelDeposits.folioId, amount: hotelDeposits.amount, refunded: hotelDeposits.refundedAmount }).from(hotelDeposits).where(inArray(hotelDeposits.folioId, ids)),
  ]);
  for (const [lineId, folio] of chosen) {
    const of = <T extends { folioId: string | null }>(rows: readonly T[]) => rows.filter((row) => row.folioId === folio._id);
    const totals = folioTotals(of(lines), folioMoneyFrom(folio, of(events), of(deposits)));
    out.set(lineId, { id: folio._id, number: folio.number, status: folio.status === "billed" ? "billed" : "open", balance: totals.balance });
  }
  return out;
}

export async function readRoomMap(query: { locationId: string }, viewer: HotelViewer): Promise<RoomMap> {
  requireDesk(viewer, FRONT_DESK_READERS);
  if (!isId(query.locationId)) throw new ValidationError({ locationId: ["Pick the branch"] });
  const locationId = query.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const now = new Date();
  const today = await shopToday(now);
  const [entries, inHouse, arriving, dayUses] = await Promise.all([branchRooms(db, locationId), staysInHouse(locationId, today), arrivalsTonight(locationId, today), dayUsesToday(locationId, today)]);
  const stays = [...inHouse, ...dayUses.filter((row) => row.status === "in_house")];
  const folios = hasPermission(viewer.permissions, FRONT_DESK_KEYS.folio) ? await foliosOfStays(stays) : new Map<string, RoomMapFolio>();
  const stayIn = new Map(stays.map((row) => [row.roomId, row]));
  // A hold past its hour holds nothing: the next booking frees its nights.
  const arrivals = [...dayUses.filter((row) => row.status === "confirmed"), ...arriving.filter((row) => row.status !== "hold" || (row.holdUntil !== null && row.holdUntil > now))];
  const arrivalIn = new Map(arrivals.map((row) => [row.roomId, row]));

  const floors = new Map<string, RoomMapFloor>();
  const rooms = entries.map(({ room, type }): RoomMapRoom => {
    const floor: FloorName = { building: room.building ?? null, floor: room.floor ?? null };
    const key = floorKey(floor);
    if (!floors.has(key)) floors.set(key, { key, ...floor });
    const stay = stayIn.get(room._id);
    const arrival = arrivalIn.get(room._id);
    const outOfOrderToday = outOfOrderOn(room, today);
    return {
      id: room._id,
      number: room.number,
      floorKey: key,
      roomType: { id: type._id, name: type.name, code: type.code ?? null },
      imageUrls: shownPictures(room.imageUrls, type.imageUrls),
      maxAdults: room.maxAdults ?? type.maxAdults,
      place: room.planX !== null && room.planY !== null && room.planWidth !== null && room.planHeight !== null ? { x: room.planX, y: room.planY, width: room.planWidth, height: room.planHeight } : null,
      state: roomMapState({ outOfOrderToday, occupancy: room.occupancy, housekeeping: room.housekeeping, stayDeparture: stay?.departure ?? null, arriving: arrival !== undefined }, today),
      occupancy: room.occupancy,
      housekeeping: room.housekeeping,
      outOfOrder: outOfOrderToday ? { reason: room.outOfOrderReason ?? null, fromDay: room.outOfOrderFrom ?? null, untilDay: room.outOfOrderUntil ?? null } : null,
      stay: stay ? { ...bookingOf(stay), folio: folios.get(stay.lineId) ?? null } : null,
      arrival: arrival ? { ...bookingOf(arrival), hold: arrival.status === "hold" } : null,
    };
  });
  return { locationId, today, floors: [...floors.values()].sort(compareFloors), rooms: rooms.sort((a, b) => compareNatural(a.number, b.number)) };
}

// ------------------------------------------------------------------ the layout

/** A room's new place, or null to let the map lay it out by itself again. */
export interface RoomPlaceInput {
  id: string;
  place: RoomPlace | null;
}

export const ROOM_LAYOUT_LIMITS = { rooms: 1000, place: 1000, size: 100 } as const;

/** The problems of a layout, by field (pure). */
export function roomLayoutProblems(rooms: readonly RoomPlaceInput[]): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!rooms.length) add("rooms", "Move a room first");
  if (rooms.length > ROOM_LAYOUT_LIMITS.rooms) add("rooms", `At most ${ROOM_LAYOUT_LIMITS.rooms} rooms at once`);
  const seen = new Set<string>();
  rooms.forEach(({ id, place }, index) => {
    if (!isId(id)) add(`rooms.${index}.id`, "Pick the room");
    else if (seen.has(id.toLowerCase())) add(`rooms.${index}.id`, "The room is in the list twice");
    else seen.add(id.toLowerCase());
    if (place === null) return;
    if (!wholeIn(place.x, 0, ROOM_LAYOUT_LIMITS.place) || !wholeIn(place.y, 0, ROOM_LAYOUT_LIMITS.place)) add(`rooms.${index}.place`, `A place is 0 to ${ROOM_LAYOUT_LIMITS.place}`);
    if (!wholeIn(place.width, 1, ROOM_LAYOUT_LIMITS.size) || !wholeIn(place.height, 1, ROOM_LAYOUT_LIMITS.size)) add(`rooms.${index}.place`, `A size is 1 to ${ROOM_LAYOUT_LIMITS.size}`);
  });
  return problems;
}

/** Saves the places sent (the branch's other rooms keep theirs) and answers the map. Any room that is not an active room of the branch: 400, nothing saved. */
export async function saveRoomLayout(input: { locationId: string; rooms: readonly RoomPlaceInput[] }, actor: Pick<HotelActor, "viewer" | "audit">): Promise<RoomMap> {
  const { viewer } = actor;
  requireHotel(viewer, HOTEL_KEYS.setup);
  if (!isId(input.locationId)) throw new ValidationError({ locationId: ["Pick the branch"] });
  const locationId = input.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  failIf(roomLayoutProblems(input.rooms));
  const places = new Map(input.rooms.map(({ id, place }) => [id.toLowerCase(), place]));
  await withTransaction("hotel.rooms.layout", async (tx) => {
    // Locked in one order, so two layouts saved at once wait for each other instead of crossing.
    const found = await tx
      .select({ id: hotelRooms._id })
      .from(hotelRooms)
      .where(and(eq(hotelRooms.locationId, locationId), eq(hotelRooms.status, "active"), inArray(hotelRooms._id, [...places.keys()])))
      .orderBy(asc(hotelRooms._id))
      .for("update");
    if (found.length !== places.size) throw new ValidationError({ rooms: ["A room is not one of this branch's rooms: open the map again"] });
    const values = sql.join(
      [...places].map(([id, place]) => sql`(${id}, ${place?.x ?? null}::integer, ${place?.y ?? null}::integer, ${place?.width ?? null}::integer, ${place?.height ?? null}::integer)`),
      sql`, `,
    );
    await tx
      .update(hotelRooms)
      .set({ planX: sql`moved.x`, planY: sql`moved.y`, planWidth: sql`moved.width`, planHeight: sql`moved.height`, updatedAt: new Date() })
      .from(sql`(values ${values}) as moved(id, x, y, width, height)`)
      .where(and(eq(hotelRooms.locationId, locationId), sql`${hotelRooms._id} = moved.id`));
    await audit(actor.audit, { action: "UPDATE", resource: "location", resourceId: locationId, resourceName: "Room map", metadata: { event: "hotel_room_layout", placed: input.rooms.filter((room) => room.place !== null).length, cleared: input.rooms.filter((room) => room.place === null).length } }, { tx });
  });
  return readRoomMap({ locationId }, viewer);
}
