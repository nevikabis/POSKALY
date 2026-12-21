import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { hotelRooms, hotelRoomTypes, locations, type HotelHousekeepingState, type HotelOccupancyState, type HotelRoomRow, type HotelRoomTypeRow } from "@/lib/pg/schema";
import { hasPermission } from "../../access/permissions";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { newId } from "../../ids";
import { clean, failIf, HOTEL_KEYS, HOTEL_READERS, idOrNotFound, imageList, isDay, isId, problemsBag, requireBranch, requireHotel, shopToday, shownPictures, textOrNull, wholeIn, wordList, type HotelViewer } from "../hotel-access";
import { hotelInventoryChanged } from "../channels/channel-hooks";
import { ensureHousekeepingTask, settleLiveTaskByHand } from "../housekeeping/turnover";
import { outOfOrderOn } from "../reservations/stay-rules";
import { endRoomWindowsInTx, futureNightsOf as bookedNightsOf, logManualWindowInTx } from "./room-out-of-order";

/**
 * BT H1 Hotel (D-781): a branch's rooms (`hotel_rooms`): number, floor, building, type, and where it differs from its type
 * its beds, amenities, AC, images and occupancy; and its status, three fields apart:
 *
 *   occupancy      vacant | occupied        (wave 2's check-in and check-out set it; the desk may correct it)
 *   housekeeping   clean | dirty | inspected (wave 2's housekeeping drives it; the desk may set it)
 *   out of order   on/off with a reason and the nights it is out (Lane S's maintenance will call `setRoomState`)
 *
 * A room is not put out of order over nights a booking holds (move the booking first: the answer names them), and is not
 * archived while it holds a booking from today on. `hotel.setup` writes rooms and out of order; `hotel.reserve` (or
 * `hotel.setup`) sets occupancy and housekeeping; whoever reads the hotel reads. Another branch's room is 404.
 *
 * BT Wave 2 Lane H3 (D-785): `setRoomState` writes in one transaction with what follows from it: a room turned `dirty` gets a
 * housekeeping task unless it has one still to finish (housekeeping/turnover.ts; so the check-out makes it by calling this), a
 * room marked clean or inspected by hand finishes its live task, and each out-of-order window is kept as a `hotel_room_blocks`
 * row (the history the board and the reports read). `hotel.housekeeping` may set a room's cleaning state too.
 */

export interface RoomInput {
  locationId: string;
  roomTypeId: string;
  number: string;
  floor?: string | null;
  building?: string | null;
  beds?: string | null;
  bedCount?: number | null;
  amenities?: string[];
  ac?: boolean | null;
  imageUrls?: string[];
  maxAdults?: number | null;
  maxChildren?: number | null;
  note?: string | null;
  sortOrder?: number;
}

export interface RoomStateInput {
  occupancy?: HotelOccupancyState;
  housekeeping?: HotelHousekeepingState;
  outOfOrder?: boolean;
  outOfOrderReason?: string | null;
  outOfOrderFrom?: string | null;
  outOfOrderUntil?: string | null;
}

export interface RoomView {
  id: string;
  locationId: string;
  locationName: string | null;
  roomType: { id: string; name: string; code: string | null };
  number: string;
  floor: string | null;
  building: string | null;
  /** The room's own value, or its type's. */
  beds: string | null;
  bedCount: number;
  amenities: string[];
  ac: boolean;
  imageUrls: string[];
  maxAdults: number;
  maxChildren: number;
  maxExtraBeds: number;
  /** What the room sets itself (null: the type's). */
  own: { beds: string | null; bedCount: number | null; ac: boolean | null; maxAdults: number | null; maxChildren: number | null; amenities: string[]; imageUrls: string[] };
  note: string | null;
  occupancy: HotelOccupancyState;
  housekeeping: HotelHousekeepingState;
  outOfOrder: boolean;
  outOfOrderReason: string | null;
  outOfOrderFrom: string | null;
  outOfOrderUntil: string | null;
  outOfOrderToday: boolean;
  statusChangedAt: string | null;
  sortOrder: number;
  status: "active" | "archived";
  updatedAt: string;
}

export function roomView(room: HotelRoomRow, type: HotelRoomTypeRow, locationName: string | null, today: string): RoomView {
  return {
    id: room._id,
    locationId: room.locationId,
    locationName,
    roomType: { id: type._id, name: type.name, code: type.code ?? null },
    number: room.number,
    floor: room.floor ?? null,
    building: room.building ?? null,
    beds: room.beds ?? type.beds ?? null,
    bedCount: room.bedCount ?? type.bedCount,
    amenities: [...new Set([...(type.amenities ?? []), ...(room.amenities ?? [])])],
    ac: room.ac ?? type.ac,
    imageUrls: shownPictures(room.imageUrls, type.imageUrls),
    maxAdults: room.maxAdults ?? type.maxAdults,
    maxChildren: room.maxChildren ?? type.maxChildren,
    maxExtraBeds: type.maxExtraBeds,
    own: { beds: room.beds ?? null, bedCount: room.bedCount ?? null, ac: room.ac ?? null, maxAdults: room.maxAdults ?? null, maxChildren: room.maxChildren ?? null, amenities: room.amenities ?? [], imageUrls: room.imageUrls ?? [] },
    note: room.note ?? null,
    occupancy: room.occupancy,
    housekeeping: room.housekeeping,
    outOfOrder: room.outOfOrder,
    outOfOrderReason: room.outOfOrderReason ?? null,
    outOfOrderFrom: room.outOfOrderFrom ?? null,
    outOfOrderUntil: room.outOfOrderUntil ?? null,
    outOfOrderToday: outOfOrderOn(room, today),
    statusChangedAt: room.statusChangedAt ? room.statusChangedAt.toISOString() : null,
    sortOrder: room.sortOrder,
    status: room.status,
    updatedAt: room.updatedAt.toISOString(),
  };
}

export interface RoomQuery {
  locationId?: string;
  roomTypeId?: string;
  status?: "active" | "archived";
  housekeeping?: HotelHousekeepingState;
}

export async function findRooms(query: RoomQuery, viewer: HotelViewer): Promise<RoomView[]> {
  requireHotel(viewer, HOTEL_READERS);
  const conditions = [eq(hotelRooms.status, query.status ?? "active")];
  if (query.locationId) conditions.push(eq(hotelRooms.locationId, query.locationId.toLowerCase()));
  if (query.roomTypeId) conditions.push(eq(hotelRooms.roomTypeId, query.roomTypeId.toLowerCase()));
  if (query.housekeeping) conditions.push(eq(hotelRooms.housekeeping, query.housekeeping));
  const rows = await db
    .select({ room: hotelRooms, type: hotelRoomTypes, locationName: locations.name })
    .from(hotelRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRooms.roomTypeId))
    .leftJoin(locations, eq(locations._id, hotelRooms.locationId))
    .where(and(...conditions))
    .orderBy(asc(hotelRooms.locationId), asc(hotelRooms.sortOrder), asc(hotelRooms.number));
  const today = await shopToday();
  return rows.filter((row) => canAccessLocation(viewer.scope, row.room.locationId)).map((row) => roomView(row.room, row.type, row.locationName ?? null, today));
}

export async function readRoom(id: string, viewer: HotelViewer): Promise<RoomView> {
  requireHotel(viewer, HOTEL_READERS);
  const roomId = idOrNotFound(id, "Room not found");
  const [row] = await db
    .select({ room: hotelRooms, type: hotelRoomTypes, locationName: locations.name })
    .from(hotelRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRooms.roomTypeId))
    .leftJoin(locations, eq(locations._id, hotelRooms.locationId))
    .where(eq(hotelRooms._id, roomId))
    .limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.room.locationId)) throw new NotFoundError("Room not found");
  return roomView(row.room, row.type, row.locationName ?? null, await shopToday());
}

/** The problems of a room, by field (pure). */
export function roomProblems(input: RoomInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!isId(input.locationId)) add("locationId", "Pick the branch");
  if (!isId(input.roomTypeId)) add("roomTypeId", "Pick the room type");
  const number = clean(input.number);
  if (!number) add("number", "Give the room its number");
  else if (number.length > 20) add("number", "At most 20 characters");
  if (clean(input.floor).length > 20) add("floor", "At most 20 characters");
  if (clean(input.building).length > 60) add("building", "At most 60 characters");
  if (clean(input.beds).length > 80) add("beds", "At most 80 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  if (input.bedCount !== undefined && input.bedCount !== null && !wholeIn(input.bedCount, 1, 20)) add("bedCount", "1 to 20 beds");
  if (input.maxAdults !== undefined && input.maxAdults !== null && !wholeIn(input.maxAdults, 1, 20)) add("maxAdults", "1 to 20 adults");
  if (input.maxChildren !== undefined && input.maxChildren !== null && !wholeIn(input.maxChildren, 0, 20)) add("maxChildren", "0 to 20 children");
  if (input.sortOrder !== undefined && !wholeIn(input.sortOrder, 0, 9999)) add("sortOrder", "0 to 9999");
  return problems;
}

export async function saveRoom(id: string | null, input: RoomInput, viewer: HotelViewer): Promise<RoomView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(roomProblems(input));
  const locationId = input.locationId.toLowerCase();
  const roomTypeId = input.roomTypeId.toLowerCase();
  requireBranch(viewer, locationId);
  const [location] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
  const [type] = await db.select({ id: hotelRoomTypes._id, status: hotelRoomTypes.status }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, roomTypeId)).limit(1);
  if (!type || type.status !== "active") throw new ValidationError({ roomTypeId: ["Room type not found"] });
  const values = {
    locationId,
    roomTypeId,
    number: clean(input.number),
    floor: textOrNull(input.floor),
    building: textOrNull(input.building),
    beds: textOrNull(input.beds),
    bedCount: input.bedCount ?? null,
    amenities: wordList(input.amenities),
    ac: input.ac ?? null,
    imageUrls: imageList(input.imageUrls),
    maxAdults: input.maxAdults ?? null,
    maxChildren: input.maxChildren ?? null,
    note: textOrNull(input.note),
    sortOrder: input.sortOrder ?? 0,
  };
  try {
    const roomId = id ? idOrNotFound(id, "Room not found") : newId();
    if (id) {
      const [before] = await db.select({ locationId: hotelRooms.locationId }).from(hotelRooms).where(eq(hotelRooms._id, roomId)).limit(1);
      if (!before || !canAccessLocation(viewer.scope, before.locationId)) throw new NotFoundError("Room not found");
      if (before.locationId !== locationId && (await futureNightsOf(roomId)).length > 0) throw new ConflictError("This room holds bookings: it cannot move to another branch until they are moved");
      await db.update(hotelRooms).set({ ...values, updatedAt: new Date() }).where(eq(hotelRooms._id, roomId));
    } else {
      await db.insert(hotelRooms).values({ _id: roomId, ...values });
    }
    return readRoom(roomId, viewer);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ number: ["This branch has a room with this number"] });
    throw error;
  }
}

/** The booked nights of a room from a day on (today when not said), with their booking's number. */
async function futureNightsOf(roomId: string, from?: string, until?: string | null): Promise<Array<{ night: string; number: string }>> {
  return bookedNightsOf(db, roomId, from ?? (await shopToday()), until);
}

export async function setRoomStatus(id: string, status: "active" | "archived", viewer: HotelViewer): Promise<RoomView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  const roomId = idOrNotFound(id, "Room not found");
  const [room] = await db.select({ locationId: hotelRooms.locationId }).from(hotelRooms).where(eq(hotelRooms._id, roomId)).limit(1);
  if (!room || !canAccessLocation(viewer.scope, room.locationId)) throw new NotFoundError("Room not found");
  if (status === "archived") {
    const booked = await futureNightsOf(roomId);
    if (booked.length) throw new ConflictError("This room holds bookings: move them first", { reservations: [...new Set(booked.map((row) => row.number))] });
  }
  try {
    await db.update(hotelRooms).set({ status, updatedAt: new Date() }).where(eq(hotelRooms._id, roomId));
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ number: ["An active room of this branch has this number"] });
    throw error;
  }
  return readRoom(roomId, viewer);
}

/** The problems of a status change, by field (pure). */
export function roomStateProblems(input: RoomStateInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.occupancy !== undefined && !["vacant", "occupied"].includes(input.occupancy)) add("occupancy", "Vacant or occupied");
  if (input.housekeeping !== undefined && !["clean", "dirty", "inspected"].includes(input.housekeeping)) add("housekeeping", "Clean, dirty or inspected");
  if (input.outOfOrderFrom !== undefined && input.outOfOrderFrom !== null && !isDay(input.outOfOrderFrom)) add("outOfOrderFrom", "A day as YYYY-MM-DD");
  if (input.outOfOrderUntil !== undefined && input.outOfOrderUntil !== null && !isDay(input.outOfOrderUntil)) add("outOfOrderUntil", "A day as YYYY-MM-DD");
  if (input.outOfOrderFrom && input.outOfOrderUntil && isDay(input.outOfOrderFrom) && isDay(input.outOfOrderUntil) && input.outOfOrderUntil <= input.outOfOrderFrom) add("outOfOrderUntil", "After the first night out");
  if (input.outOfOrder === true && !clean(input.outOfOrderReason)) add("outOfOrderReason", "Say why the room is out of order");
  if (clean(input.outOfOrderReason).length > 300) add("outOfOrderReason", "At most 300 characters");
  return problems;
}

/**
 * A room's status: occupancy and housekeeping (`hotel.reserve` or `hotel.setup`), out of order (`hotel.setup`). Out of
 * order over nights a booking holds is refused (409, the bookings named). The fields not sent stay. Wave 2 (check-in/out,
 * housekeeping) and Lane S (maintenance) call this.
 */
export async function setRoomState(id: string, input: RoomStateInput, viewer: HotelViewer): Promise<RoomView> {
  if (input.outOfOrder !== undefined || input.outOfOrderFrom !== undefined || input.outOfOrderUntil !== undefined || input.outOfOrderReason !== undefined) requireHotel(viewer, HOTEL_KEYS.setup);
  // BT H3 (D-785): housekeeping (`hotel.housekeeping`) sets a room's cleaning state alone.
  else if (!(input.occupancy === undefined && input.housekeeping !== undefined && hasPermission(viewer.permissions, "hotel.housekeeping"))) requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.setup]);
  failIf(roomStateProblems(input));
  const roomId = idOrNotFound(id, "Room not found");
  const [room] = await db.select().from(hotelRooms).where(eq(hotelRooms._id, roomId)).limit(1);
  if (!room || !canAccessLocation(viewer.scope, room.locationId)) throw new NotFoundError("Room not found");
  const patch: Partial<typeof hotelRooms.$inferInsert> = {};
  if (input.occupancy !== undefined) patch.occupancy = input.occupancy;
  if (input.housekeeping !== undefined) patch.housekeeping = input.housekeeping;
  if (input.outOfOrder === false) {
    Object.assign(patch, { outOfOrder: false, outOfOrderReason: null, outOfOrderFrom: null, outOfOrderUntil: null });
  } else if (input.outOfOrder === true || (room.outOfOrder && (input.outOfOrderFrom !== undefined || input.outOfOrderUntil !== undefined || input.outOfOrderReason !== undefined))) {
    const from = input.outOfOrderFrom !== undefined ? input.outOfOrderFrom : room.outOfOrderFrom;
    const until = input.outOfOrderUntil !== undefined ? input.outOfOrderUntil : room.outOfOrderUntil;
    if (from && until && until <= from) throw new ValidationError({ outOfOrderUntil: ["After the first night out"] });
    const today = await shopToday();
    const clash = await futureNightsOf(roomId, from && from > today ? from : today, until);
    if (clash.length) throw new ConflictError(`Bookings hold this room on ${clash[0]!.night}: move them first`, { reservations: [...new Set(clash.map((row) => row.number))] });
    Object.assign(patch, { outOfOrder: true, outOfOrderReason: textOrNull(input.outOfOrderReason) ?? room.outOfOrderReason, outOfOrderFrom: from ?? null, outOfOrderUntil: until ?? null });
  }
  if (Object.keys(patch).length) {
    const userId = isId(viewer.userId) ? viewer.userId.toLowerCase() : null;
    const day = await shopToday();
    await withTransaction("hotel.room.state", async (tx: Tx) => {
      await tx.update(hotelRooms).set({ ...patch, statusChangedAt: new Date(), statusChangedBy: userId, updatedAt: new Date() }).where(eq(hotelRooms._id, roomId));
      // BT H3 (D-785): what follows from the change, in the same transaction.
      if (patch.housekeeping === "dirty") await ensureHousekeepingTask(tx, { roomId, locationId: room.locationId, kind: "turnover", day, createdBy: userId });
      else if (patch.housekeeping === "clean" || patch.housekeeping === "inspected") await settleLiveTaskByHand(tx, roomId, patch.housekeeping, userId);
      if (patch.outOfOrder === true) await logManualWindowInTx(tx, room, { fromDay: patch.outOfOrderFrom ?? null, untilDay: patch.outOfOrderUntil ?? null, reason: patch.outOfOrderReason ?? null }, userId);
      else if (patch.outOfOrder === false && room.outOfOrder) await endRoomWindowsInTx(tx, roomId, userId);
      // BT H4 (D-788): a room in or out of service moves what the channels sell.
      if (patch.outOfOrder !== undefined) await hotelInventoryChanged(tx, { roomId });
    });
  }
  return readRoom(roomId, viewer);
}

/** Rooms by id, with their type (for the booking and the calendar). Internal. */
export async function roomsWithTypes(roomIds: readonly string[]) {
  if (!roomIds.length) return [];
  return db.select({ room: hotelRooms, type: hotelRoomTypes }).from(hotelRooms).innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRooms.roomTypeId)).where(inArray(hotelRooms._id, [...roomIds]));
}

/** A branch's active rooms with their types, in the calendar's order. Internal (the booking, availability and calendar). */
export async function branchRooms(executor: Executor, locationId: string) {
  return executor
    .select({ room: hotelRooms, type: hotelRoomTypes })
    .from(hotelRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRooms.roomTypeId))
    .where(and(eq(hotelRooms.locationId, locationId), eq(hotelRooms.status, "active")))
    .orderBy(asc(hotelRooms.sortOrder), asc(hotelRooms.number));
}
