import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelRooms, hotelRoomTypes, type HotelRoomTypeRow } from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../../api/errors";
import { newId } from "../../ids";
import { clean, failIf, HOTEL_KEYS, HOTEL_READERS, idOrNotFound, imageList, problemsBag, requireHotel, shopToday, textOrNull, wholeIn, wordList, type HotelViewer } from "../hotel-access";
import { outOfOrderOn } from "../reservations/stay-rules";

/**
 * BT H1 Hotel (D-781): room types (`hotel_room_types`): what a Deluxe or a Twin is (occupancy, extra beds, beds, amenities,
 * AC, images) and its inventory: the active rooms of the type at each branch, and how many are out of order today. A type
 * with active rooms is not archived (move or archive the rooms first). `hotel.setup` writes; whoever reads the hotel reads.
 */

export interface RoomTypeInput {
  name: string;
  code?: string | null;
  description?: string | null;
  baseAdults?: number;
  baseChildren?: number;
  maxAdults?: number;
  maxChildren?: number;
  maxExtraBeds?: number;
  beds?: string | null;
  bedCount?: number;
  amenities?: string[];
  ac?: boolean;
  imageUrls?: string[];
  sizeSqft?: number | null;
  sortOrder?: number;
}

export interface RoomTypeInventory {
  locationId: string;
  rooms: number;
  outOfOrderToday: number;
}

export interface RoomTypeView {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  baseAdults: number;
  baseChildren: number;
  maxAdults: number;
  maxChildren: number;
  maxExtraBeds: number;
  beds: string | null;
  bedCount: number;
  amenities: string[];
  ac: boolean;
  imageUrls: string[];
  sizeSqft: number | null;
  sortOrder: number;
  status: "active" | "archived";
  /** Active rooms of the type, by branch (only the branches the member sees). */
  inventory: RoomTypeInventory[];
  roomCount: number;
  updatedAt: string;
}

export function roomTypeView(row: HotelRoomTypeRow, inventory: RoomTypeInventory[] = []): RoomTypeView {
  return {
    id: row._id,
    name: row.name,
    code: row.code ?? null,
    description: row.description ?? null,
    baseAdults: row.baseAdults,
    baseChildren: row.baseChildren,
    maxAdults: row.maxAdults,
    maxChildren: row.maxChildren,
    maxExtraBeds: row.maxExtraBeds,
    beds: row.beds ?? null,
    bedCount: row.bedCount,
    amenities: row.amenities ?? [],
    ac: row.ac,
    imageUrls: row.imageUrls ?? [],
    sizeSqft: row.sizeSqft ?? null,
    sortOrder: row.sortOrder,
    status: row.status,
    inventory,
    roomCount: inventory.reduce((sum, entry) => sum + entry.rooms, 0),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function findRoomTypes(query: { status?: "active" | "archived"; locationId?: string }, viewer: HotelViewer): Promise<RoomTypeView[]> {
  requireHotel(viewer, HOTEL_READERS);
  const rows = await db
    .select()
    .from(hotelRoomTypes)
    .where(eq(hotelRoomTypes.status, query.status ?? "active"))
    .orderBy(asc(hotelRoomTypes.sortOrder), asc(hotelRoomTypes.name));
  const rooms = await db
    .select({ roomTypeId: hotelRooms.roomTypeId, locationId: hotelRooms.locationId, outOfOrder: hotelRooms.outOfOrder, outOfOrderFrom: hotelRooms.outOfOrderFrom, outOfOrderUntil: hotelRooms.outOfOrderUntil })
    .from(hotelRooms)
    .where(and(eq(hotelRooms.status, "active"), query.locationId ? eq(hotelRooms.locationId, query.locationId.toLowerCase()) : sql`true`));
  const today = await shopToday();
  const byType = new Map<string, Map<string, RoomTypeInventory>>();
  for (const room of rooms) {
    if (!canAccessLocation(viewer.scope, room.locationId)) continue;
    const perLocation = byType.get(room.roomTypeId) ?? new Map<string, RoomTypeInventory>();
    const entry = perLocation.get(room.locationId) ?? { locationId: room.locationId, rooms: 0, outOfOrderToday: 0 };
    entry.rooms += 1;
    if (outOfOrderOn(room, today)) entry.outOfOrderToday += 1;
    perLocation.set(room.locationId, entry);
    byType.set(room.roomTypeId, perLocation);
  }
  return rows.map((row) => roomTypeView(row, [...(byType.get(row._id)?.values() ?? [])]));
}

export async function readRoomType(id: string, viewer: HotelViewer): Promise<RoomTypeView> {
  requireHotel(viewer, HOTEL_READERS);
  const typeId = idOrNotFound(id, "Room type not found");
  const [row] = await db.select().from(hotelRoomTypes).where(eq(hotelRoomTypes._id, typeId)).limit(1);
  if (!row) throw new NotFoundError("Room type not found");
  const all = await findRoomTypes({ status: row.status }, viewer);
  return all.find((entry) => entry.id === typeId) ?? roomTypeView(row);
}

/** The problems of a room type, by field (pure). */
export function roomTypeProblems(input: RoomTypeInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const name = clean(input.name);
  if (!name) add("name", "Name the room type");
  else if (name.length > 80) add("name", "At most 80 characters");
  if (clean(input.code).length > 12) add("code", "At most 12 characters");
  if (clean(input.description).length > 500) add("description", "At most 500 characters");
  if (clean(input.beds).length > 80) add("beds", "At most 80 characters");
  const maxAdults = input.maxAdults ?? 2;
  const maxChildren = input.maxChildren ?? 1;
  if (!wholeIn(maxAdults, 1, 20)) add("maxAdults", "1 to 20 adults");
  if (!wholeIn(maxChildren, 0, 20)) add("maxChildren", "0 to 20 children");
  if (!wholeIn(input.baseAdults ?? 2, 1, 20) || (input.baseAdults ?? 2) > maxAdults) add("baseAdults", "1 adult up to the most the room takes");
  if (!wholeIn(input.baseChildren ?? 0, 0, 20) || (input.baseChildren ?? 0) > maxChildren) add("baseChildren", "Up to the most children the room takes");
  if (!wholeIn(input.maxExtraBeds ?? 0, 0, 10)) add("maxExtraBeds", "0 to 10 extra beds");
  if (!wholeIn(input.bedCount ?? 1, 1, 20)) add("bedCount", "1 to 20 beds");
  if (input.sizeSqft !== undefined && input.sizeSqft !== null && !wholeIn(input.sizeSqft, 1, 100000)) add("sizeSqft", "1 to 100,000 sq ft");
  if (input.sortOrder !== undefined && !wholeIn(input.sortOrder, 0, 9999)) add("sortOrder", "0 to 9999");
  return problems;
}

export async function saveRoomType(id: string | null, input: RoomTypeInput, viewer: HotelViewer): Promise<RoomTypeView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(roomTypeProblems(input));
  const values = {
    name: clean(input.name),
    code: textOrNull(input.code)?.toUpperCase() ?? null,
    description: textOrNull(input.description),
    baseAdults: input.baseAdults ?? 2,
    baseChildren: input.baseChildren ?? 0,
    maxAdults: input.maxAdults ?? 2,
    maxChildren: input.maxChildren ?? 1,
    maxExtraBeds: input.maxExtraBeds ?? 0,
    beds: textOrNull(input.beds),
    bedCount: input.bedCount ?? 1,
    amenities: wordList(input.amenities),
    ac: input.ac ?? true,
    imageUrls: imageList(input.imageUrls),
    sizeSqft: input.sizeSqft ?? null,
    sortOrder: input.sortOrder ?? 0,
  };
  try {
    const typeId = id ? idOrNotFound(id, "Room type not found") : newId();
    if (id) {
      const [row] = await db.update(hotelRoomTypes).set({ ...values, updatedAt: new Date() }).where(eq(hotelRoomTypes._id, typeId)).returning({ id: hotelRoomTypes._id });
      if (!row) throw new NotFoundError("Room type not found");
    } else {
      await db.insert(hotelRoomTypes).values({ _id: typeId, ...values });
    }
    return readRoomType(typeId, viewer);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["A room type with this name or code exists"] });
    throw error;
  }
}

export async function setRoomTypeStatus(id: string, status: "active" | "archived", viewer: HotelViewer): Promise<RoomTypeView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  const typeId = idOrNotFound(id, "Room type not found");
  if (status === "archived") {
    const [inUse] = await db.select({ id: hotelRooms._id }).from(hotelRooms).where(and(eq(hotelRooms.roomTypeId, typeId), eq(hotelRooms.status, "active"))).limit(1);
    if (inUse) throw new ConflictError("This room type still has rooms: archive them or give them another type first");
  }
  try {
    const [row] = await db.update(hotelRoomTypes).set({ status, updatedAt: new Date() }).where(eq(hotelRoomTypes._id, typeId)).returning({ id: hotelRoomTypes._id });
    if (!row) throw new NotFoundError("Room type not found");
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["An active room type has this name or code"] });
    throw error;
  }
  return readRoomType(typeId, viewer);
}
