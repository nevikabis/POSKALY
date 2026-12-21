import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  customers,
  hotelAgents,
  hotelFolioLines,
  hotelGuests,
  hotelReservationEvents,
  hotelReservationGuests,
  hotelReservationRooms,
  hotelReservations,
  hotelRoomNights,
  locations,
  type HotelEventKind,
  type HotelGuestKind,
  type HotelNightReleaseReason,
  type HotelReservationRoomRow,
  type HotelReservationRow,
  type HotelReservationSource,
  type HotelRoomRow,
  type HotelRoomTypeRow,
} from "@/lib/pg/schema";
import { TransactionRetryError, withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { newId } from "../../ids";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import { requireFolioForNewNights } from "../folio/folio-store";
import { clean, failIf, HOTEL_KEYS, idOrNotFound, isDay, isId, mayHotel, moneyOk, problemsBag, requireBranch, requireHotel, round4, shopToday, textOrNull, wholeIn, type HotelViewer } from "../hotel-access";
import { readHotelSettings, type HotelSettings } from "../hotel-settings";
import { hotelInventoryChanged } from "../channels/channel-hooks";
import { pricingFor, pricingPlanOf, type LinePricing } from "../rates/rate-plans";
import { quoteNights } from "../rates/rate-rules";
import { branchRooms } from "../rooms/rooms";
import { ownerKey, releaseExpiredHoldsIn, takenNightsIn, type TakenRead } from "./availability";
import { readReservation, type ReservationView } from "./reservation-views";
import { applyStayPolicyIn, readStayPolicy } from "./stay-policy";
import { isFree, nightChanges, nightsOf, occupancyProblem, outOfOrderOn, pickRoomsForNights, take, type PickRoom } from "./stay-rules";

/**
 * BT H1 Hotel (D-781): room-night reservations. A stay is its own record (never an appointment): a booking
 * (`hotel_reservations`) with its rooms (`hotel_reservation_rooms`, a group is many) and one row per room per night
 * (`hotel_room_nights`) holding the night's posted rate.
 *
 * - **By room type or a given room.** A room asked for (`roomId`) is pinned and assigned; a room booked by type takes, for
 *   each night, a free room of the type (one room for the whole stay when there is one) and shows as not assigned until
 *   the desk assigns it. A pinned room or an assignment may move a type booking's unassigned nights to another free room
 *   of their type; an assigned booking is never moved for another.
 * - **No overbooking.** The free rooms are read inside the transaction (REPEATABLE READ), and the unique index
 *   `hotel_room_nights_room_night_key` (tenant, room, night, active) refuses a second stay in a room on a night whatever
 *   two requests do at once: the loser's transaction is run again (`TransactionRetryError`), sees the room taken, picks
 *   another or answers 409 "No … room is free on …".
 * - **Statuses.** `hold` (kept until `hold_until`, the shop's hold hours; a lapsed hold's nights are freed by the next
 *   booking transaction of its branch), `confirmed`, `cancelled` (with a reason), `no_show` (from the arrival day); BT H2
 *   (D-784): `in_house` from check-in and `checked_out` (hotel/front-desk). An in-house stay may still change its departure
 *   (not to before today, never releasing a night its folio was charged), move a room from tonight on (the nights slept stay
 *   where they were, the rates kept) and change its staying guests; nothing else.
 * - **Amend.** New arrival and departure: kept nights keep their posted rate, removed nights are released (`amended`),
 *   added nights take the line's room (assigned) or a free room of its type, priced by the line's plan as it is now.
 * - **Numbers** are taken inside the transaction (`HR-000001`); the caller's `clientRequestId` makes a retried request one
 *   booking. Every change bumps `version` (a stale `version` is 409) and writes an event.
 *
 * `hotel.reserve` writes; a typed rate needs `hotel.rate_override`. Another branch's booking is 404.
 */

const NIGHT_KEY = "hotel_room_nights_room_night_key";
const REQUEST_KEY = "hotel_reservations_request_key";
const NUMBER_KIND = "hotel-reservation";
const NUMBER_PREFIX = "HR-";

export const RESERVATION_SOURCES: readonly HotelReservationSource[] = ["walk_in", "phone", "email", "website", "corporate", "agent", "ota", "other"];

export interface ReservationRoomInput {
  /** Booked by type (a free room of it is taken); or… */
  roomTypeId?: string | null;
  /** …this very room (pinned). */
  roomId?: string | null;
  ratePlanId?: string | null;
  adults: number;
  children?: number;
  extraBeds?: number;
  /** A typed room rate per night (`hotel.rate_override`); null: the plan's. */
  nightlyRate?: number | null;
  /** The primary staying guest. */
  guestId?: string | null;
}

export interface ReservationInput {
  locationId: string;
  arrival: string;
  departure: string;
  status?: "hold" | "confirmed";
  source?: HotelReservationSource;
  sourceRef?: string | null;
  bookerCustomerId?: string | null;
  bookerName?: string | null;
  bookerPhone?: string | null;
  bookerEmail?: string | null;
  groupName?: string | null;
  specialRequests?: string | null;
  note?: string | null;
  rooms: ReservationRoomInput[];
  clientRequestId?: string | null;
  /** BT H4 (D-788): the travel agent, company or OTA the booking came through (`hotel_agents`); its commission accrues at check-out. */
  agentId?: string | null;
  /** BT H4 (D-788): more writes inside the booking's own transaction (the channel manager links its reservation there). Not over HTTP. */
  afterWrite?: ((tx: Tx, reservationId: string) => Promise<void>) | null;
}

const actorOf = (viewer: HotelViewer) => (isId(viewer.userId) ? viewer.userId.toLowerCase() : null);

/** The problems of a room line, by field (pure). */
export function roomLineProblems(line: ReservationRoomInput, field: string, add: (field: string, message: string) => void): void {
  if (!line || typeof line !== "object") return add(field, "A room to book");
  const byRoom = line.roomId !== undefined && line.roomId !== null;
  if (byRoom && !isId(line.roomId)) add(`${field}.roomId`, "Pick the room");
  if (!byRoom && !isId(line.roomTypeId)) add(`${field}.roomTypeId`, "Pick a room type or a room");
  if (line.ratePlanId !== undefined && line.ratePlanId !== null && !isId(line.ratePlanId)) add(`${field}.ratePlanId`, "Pick the rate plan");
  if (!wholeIn(line.adults, 1, 20)) add(`${field}.adults`, "1 to 20 adults");
  if (line.children !== undefined && !wholeIn(line.children, 0, 20)) add(`${field}.children`, "0 to 20 children");
  if (line.extraBeds !== undefined && !wholeIn(line.extraBeds, 0, 10)) add(`${field}.extraBeds`, "0 to 10 extra beds");
  if (line.nightlyRate !== undefined && line.nightlyRate !== null && !moneyOk(line.nightlyRate)) add(`${field}.nightlyRate`, "A price of 0 or more");
  if (line.guestId !== undefined && line.guestId !== null && !isId(line.guestId)) add(`${field}.guestId`, "Pick the guest");
}

/** The problems of a booking, by field (pure). */
export function reservationProblems(input: ReservationInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!isId(input.locationId)) add("locationId", "Pick the branch");
  if (!isDay(input.arrival)) add("arrival", "A day as YYYY-MM-DD");
  if (!isDay(input.departure)) add("departure", "A day as YYYY-MM-DD");
  else if (isDay(input.arrival) && input.departure <= input.arrival) add("departure", "After the arrival");
  if (input.status !== undefined && input.status !== "hold" && input.status !== "confirmed") add("status", "Hold or confirmed");
  if (input.source !== undefined && !RESERVATION_SOURCES.includes(input.source)) add("source", "Walk-in, phone, email, website, corporate, agent, OTA or other");
  if (clean(input.sourceRef).length > 80) add("sourceRef", "At most 80 characters");
  if (input.bookerCustomerId !== undefined && input.bookerCustomerId !== null && !isId(input.bookerCustomerId)) add("bookerCustomerId", "Pick the customer");
  if (!input.bookerCustomerId && !clean(input.bookerName)) add("bookerName", "Who is booking? Pick a customer or write a name");
  if (clean(input.bookerName).length > 160) add("bookerName", "At most 160 characters");
  if (clean(input.bookerPhone).length > 40) add("bookerPhone", "At most 40 characters");
  if (clean(input.bookerEmail).length > 160) add("bookerEmail", "At most 160 characters");
  if (clean(input.groupName).length > 120) add("groupName", "At most 120 characters");
  if (clean(input.specialRequests).length > 1000) add("specialRequests", "At most 1,000 characters");
  if (clean(input.note).length > 1000) add("note", "At most 1,000 characters");
  if (input.clientRequestId !== undefined && input.clientRequestId !== null && !/^[A-Za-z0-9_-]{8,64}$/.test(input.clientRequestId)) add("clientRequestId", "Not a request key");
  if (input.agentId !== undefined && input.agentId !== null && !isId(input.agentId)) add("agentId", "Pick the agent");
  if (!Array.isArray(input.rooms) || input.rooms.length === 0) add("rooms", "Book at least one room");
  else if (input.rooms.length > 50) add("rooms", "At most 50 rooms in one booking");
  else input.rooms.forEach((line, index) => roomLineProblems(line, `rooms.${index}`, add));
  const pinned = (input.rooms ?? []).map((line) => line?.roomId?.toLowerCase()).filter((id): id is string => Boolean(id));
  if (new Set(pinned).size !== pinned.length) add("rooms", "The same room twice");
  return problems;
}

/** A line made ready to be placed: its type, the room asked for, its pricing and people. */
interface PlannedLine {
  lineId: string;
  field: string;
  roomTypeId: string;
  pinnedRoomId: string | null;
  pricing: LinePricing;
  people: { adults: number; children: number; extraBeds: number };
  override: number | null;
  guestId: string | null;
}

interface BranchRoom {
  room: HotelRoomRow;
  type: HotelRoomTypeRow;
}

const pickOf = (entry: BranchRoom): PickRoom => ({ id: entry.room._id, roomTypeId: entry.room.roomTypeId, outOfOrder: entry.room.outOfOrder, outOfOrderFrom: entry.room.outOfOrderFrom ?? null, outOfOrderUntil: entry.room.outOfOrderUntil ?? null });

/** What placing a line's nights does: rooms per night, and other bookings' unassigned nights moved out of the way. */
interface Placement {
  byNight: Map<string, string>;
  moves: Array<{ nightId: string; roomId: string }>;
}

/**
 * The nights of a line in one room (asked for or assigned): each taken night must be another booking's unassigned night
 * that can move to another free room of its type that night; otherwise 409 naming the night.
 */
function placeInRoom(roomEntry: BranchRoom, nights: readonly string[], read: TakenRead, rooms: readonly BranchRoom[], field: string): Placement {
  const room = pickOf(roomEntry);
  const moves: Placement["moves"] = [];
  for (const night of nights) {
    if (outOfOrderOn(room, night)) throw new ConflictError(`Room ${roomEntry.room.number} is out of order on ${night}`, { field, night });
    if (isFree(room, night, read.taken)) continue;
    const owner = read.owners.get(ownerKey(room.id, night));
    if (!owner) throw new ConflictError(`Room ${roomEntry.room.number} is taken on ${night}`, { field, night });
    if (owner.assigned) throw new ConflictError(`Room ${roomEntry.room.number} is taken on ${night}`, { field, night });
    const other = rooms.find((entry) => entry.room._id !== room.id && entry.room.roomTypeId === owner.roomTypeId && isFree(pickOf(entry), night, read.taken));
    if (!other) throw new ConflictError(`Room ${roomEntry.room.number} is taken on ${night}`, { field, night });
    moves.push({ nightId: owner.nightId, roomId: other.room._id });
    // The moved night now sits in the other room; this room's night is free for the line.
    read.taken.get(room.id)?.delete(night);
    take(read.taken, other.room._id, [night]);
    read.owners.delete(ownerKey(room.id, night));
    read.owners.set(ownerKey(other.room._id, night), { ...owner });
  }
  take(read.taken, room.id, nights);
  return { byNight: new Map(nights.map((night) => [night, room.id])), moves };
}

/** The nights of a line booked by type: a free room of the type per night (one room when there is one). */
function placeByType(type: HotelRoomTypeRow, nights: readonly string[], read: TakenRead, rooms: readonly BranchRoom[], prefer: string | null, field: string): Placement {
  const candidates = rooms.filter((entry) => entry.room.roomTypeId === type._id).map(pickOf);
  const picked = pickRoomsForNights(candidates, nights, read.taken, prefer);
  if (!picked.byNight) throw new ConflictError(`No ${type.name} room is free on ${picked.short}`, { field, night: picked.short });
  for (const [night, roomId] of picked.byNight) take(read.taken, roomId, [night]);
  return { byNight: picked.byNight, moves: [] };
}

async function applyMoves(tx: Tx, moves: Placement["moves"]): Promise<void> {
  for (const move of moves) await tx.update(hotelRoomNights).set({ roomId: move.roomId, updatedAt: new Date() }).where(eq(hotelRoomNights._id, move.nightId));
}

/** Prices and writes a line's nights. */
async function insertNights(
  tx: Tx,
  ids: { reservationId: string; lineId: string; locationId: string },
  line: Pick<PlannedLine, "roomTypeId" | "pricing" | "people" | "override">,
  placement: Placement,
  nights: readonly string[],
  settings: HotelSettings,
): Promise<number> {
  if (!nights.length) return 0;
  const quote = quoteNights(line.pricing.plan ? pricingPlanOf(line.pricing.plan) : null, line.pricing.prices, nights, settings.weekendNights, { ...line.people, baseAdults: line.pricing.type.baseAdults, baseChildren: line.pricing.type.baseChildren }, line.override);
  await tx.insert(hotelRoomNights).values(
    quote.nights.map((night) => ({
      _id: newId(),
      reservationId: ids.reservationId,
      reservationRoomId: ids.lineId,
      roomTypeId: line.roomTypeId,
      roomId: placement.byNight.get(night.night)!,
      locationId: ids.locationId,
      night: night.night,
      ratePlanId: line.pricing.plan?._id ?? null,
      priceSource: night.source,
      rate: night.rate,
      extraAdults: night.extraAdults,
      extraChildren: night.extraChildren,
      extraBeds: night.extraBeds,
      amount: night.amount,
    })),
  );
  return quote.total;
}

/** Re-sums a booking's lines and header from their active nights. */
async function retotal(tx: Tx, reservationId: string, patch: Partial<typeof hotelReservations.$inferInsert> = {}, version?: number): Promise<void> {
  const sums = await tx
    .select({ lineId: hotelRoomNights.reservationRoomId, total: sql<string>`coalesce(sum(${hotelRoomNights.amount}), 0)` })
    .from(hotelRoomNights)
    .where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active")))
    .groupBy(hotelRoomNights.reservationRoomId);
  const byLine = new Map(sums.map((row) => [row.lineId, round4(Number(row.total))]));
  const lines = await tx.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, reservationId));
  for (const line of lines) {
    const total = line.status === "active" ? (byLine.get(line._id) ?? 0) : 0;
    if (total !== line.lineTotal) await tx.update(hotelReservationRooms).set({ lineTotal: total, updatedAt: new Date() }).where(eq(hotelReservationRooms._id, line._id));
  }
  const active = lines.filter((line) => line.status === "active");
  await tx
    .update(hotelReservations)
    .set({
      ...patch,
      roomTotal: round4(active.reduce((sum, line) => sum + (byLine.get(line._id) ?? 0), 0)),
      roomCount: active.length,
      adults: active.reduce((sum, line) => sum + line.adults, 0),
      children: active.reduce((sum, line) => sum + line.children, 0),
      ...(version !== undefined ? { version } : {}),
      updatedAt: new Date(),
    })
    .where(eq(hotelReservations._id, reservationId));
}

async function event(tx: Tx, reservationId: string, kind: HotelEventKind, viewer: HotelViewer, detail: Record<string, unknown> = {}): Promise<void> {
  await tx.insert(hotelReservationEvents).values({ reservationId, kind, detail, actorId: actorOf(viewer) });
  // BT H4 (D-788): the channel manager marks the booking's room types and nights for the push, in this transaction.
  if (kind !== "guests_changed" && kind !== "agent_changed") await hotelInventoryChanged(tx, { reservationId });
}

async function releaseNights(tx: Tx, where: { reservationId: string; lineId?: string; nights?: readonly string[] }, reason: HotelNightReleaseReason): Promise<void> {
  const conditions = [eq(hotelRoomNights.reservationId, where.reservationId), eq(hotelRoomNights.status, "active")];
  if (where.lineId) conditions.push(eq(hotelRoomNights.reservationRoomId, where.lineId));
  if (where.nights) {
    if (!where.nights.length) return;
    conditions.push(inArray(hotelRoomNights.night, [...where.nights]));
  }
  const now = new Date();
  await tx.update(hotelRoomNights).set({ status: "released", releasedAt: now, releaseReason: reason, updatedAt: now }).where(and(...conditions));
}

/** A night clash found by the unique index: run the transaction again (it then sees the room taken). */
function retryOnNightClash(error: unknown): never {
  if (uniqueViolationConstraint(error) === NIGHT_KEY) throw new TransactionRetryError("A room was taken by another booking meanwhile", error);
  throw error;
}

/** Validates a line against the branch's rooms and its plan (inside the transaction). */
async function planLine(tx: Tx, line: ReservationRoomInput, field: string, rooms: readonly BranchRoom[], nights: readonly string[], bookerCustomerId: string | null, viewer: HotelViewer): Promise<PlannedLine> {
  const pinnedRoomId = line.roomId ? line.roomId.toLowerCase() : null;
  let roomTypeId = line.roomTypeId ? line.roomTypeId.toLowerCase() : null;
  let roomEntry: BranchRoom | undefined;
  if (pinnedRoomId) {
    roomEntry = rooms.find((entry) => entry.room._id === pinnedRoomId);
    if (!roomEntry) throw new ValidationError({ [`${field}.roomId`]: ["This room is not one of the branch's rooms"] });
    if (roomTypeId && roomTypeId !== roomEntry.room.roomTypeId) throw new ValidationError({ [`${field}.roomId`]: [`Room ${roomEntry.room.number} is not a room of this type`] });
    roomTypeId = roomEntry.room.roomTypeId;
  }
  if (!roomTypeId) throw new ValidationError({ [`${field}.roomTypeId`]: ["Pick a room type or a room"] });
  const override = line.nightlyRate ?? null;
  if (override !== null) requireHotel(viewer, HOTEL_KEYS.rateOverride, "You may not type a room's rate");
  const pricing = await pricingFor(tx, { roomTypeId, ratePlanId: line.ratePlanId ? line.ratePlanId.toLowerCase() : null, nightlyRate: override, bookerCustomerId, nights }, `${field}.ratePlanId`);
  const people = { adults: line.adults, children: line.children ?? 0, extraBeds: line.extraBeds ?? 0 };
  const limits = roomEntry
    ? { maxAdults: roomEntry.room.maxAdults ?? pricing.type.maxAdults, maxChildren: roomEntry.room.maxChildren ?? pricing.type.maxChildren, maxExtraBeds: pricing.type.maxExtraBeds }
    : pricing.type;
  const fits = occupancyProblem(people, limits);
  if (fits) throw new ValidationError({ [`${field}.adults`]: [fits] });
  const guestId = line.guestId ? line.guestId.toLowerCase() : null;
  if (guestId) {
    const [guest] = await tx.select({ id: hotelGuests._id, status: hotelGuests.status }).from(hotelGuests).where(eq(hotelGuests._id, guestId)).limit(1);
    if (!guest || guest.status !== "active") throw new ValidationError({ [`${field}.guestId`]: ["Guest not found"] });
  }
  return { lineId: newId(), field, roomTypeId, pinnedRoomId, pricing, people, override, guestId };
}

/** Places planned lines' nights: rooms asked for first, then the type bookings. */
function placeLines(lines: readonly PlannedLine[], nights: readonly string[], read: TakenRead, rooms: readonly BranchRoom[]): Map<string, Placement> {
  const placements = new Map<string, Placement>();
  for (const line of lines.filter((entry) => entry.pinnedRoomId)) {
    placements.set(line.lineId, placeInRoom(rooms.find((entry) => entry.room._id === line.pinnedRoomId)!, nights, read, rooms, line.field));
  }
  for (const line of lines.filter((entry) => !entry.pinnedRoomId)) {
    placements.set(line.lineId, placeByType(line.pricing.type, nights, read, rooms, null, line.field));
  }
  return placements;
}

async function bookerOf(input: Pick<ReservationInput, "bookerCustomerId" | "bookerName" | "bookerPhone" | "bookerEmail">) {
  const customerId = input.bookerCustomerId ? input.bookerCustomerId.toLowerCase() : null;
  if (!customerId) return { customerId: null, name: clean(input.bookerName), phone: textOrNull(input.bookerPhone), email: textOrNull(input.bookerEmail)?.toLowerCase() ?? null };
  const [customer] = await db.select({ name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new ValidationError({ bookerCustomerId: ["Customer not found"] });
  return {
    customerId,
    name: clean(input.bookerName) || customer.name,
    phone: textOrNull(input.bookerPhone) ?? customer.phone ?? null,
    email: textOrNull(input.bookerEmail)?.toLowerCase() ?? customer.email ?? null,
  };
}

async function byRequestKey(key: string): Promise<string | null> {
  const [row] = await db.select({ id: hotelReservations._id }).from(hotelReservations).where(eq(hotelReservations.clientRequestId, key)).limit(1);
  return row?.id ?? null;
}

/** Books rooms for nights. A retried request (the same `clientRequestId`) answers the booking it made. */
export async function createReservation(input: ReservationInput, viewer: HotelViewer): Promise<ReservationView> {
  requireHotel(viewer, HOTEL_KEYS.reserve);
  failIf(reservationProblems(input));
  const locationId = input.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  if (input.clientRequestId) {
    const made = await byRequestKey(input.clientRequestId);
    if (made) return readReservation(made, viewer);
  }
  const [location] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
  const settings = await readHotelSettings();
  const today = await shopToday();
  const nights = nightsOf(input.arrival, input.departure);
  if (input.arrival < today) throw new ValidationError({ arrival: ["A booking cannot start in the past"] });
  if (nights.length > settings.maxStayNights) throw new ValidationError({ departure: [`At most ${settings.maxStayNights} nights`] });
  const booker = await bookerOf(input);
  const agentId = input.agentId ? input.agentId.toLowerCase() : null;
  if (agentId) {
    const [agent] = await db.select({ id: hotelAgents._id, status: hotelAgents.status }).from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1);
    if (!agent || agent.status !== "active") throw new ValidationError({ agentId: ["Agent not found"] });
  }
  const status = input.status ?? "confirmed";
  // HC lane C (D-812, HC-11): the booking keeps the cancellation and no-show policy of today.
  const policy = await readStayPolicy();
  const reservationId = newId();
  await prepareDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: hotelReservations.number } });
  try {
    await withTransaction("hotel.reservation.create", async (tx) => {
      try {
        const now = new Date();
        await releaseExpiredHoldsIn(tx, now, { locationId, fromNight: input.arrival, toNight: input.departure });
        const rooms = (await branchRooms(tx, locationId)).filter((entry) => entry.type.status === "active");
        const lines: PlannedLine[] = [];
        for (const [index, line] of input.rooms.entries()) lines.push(await planLine(tx, line, `rooms.${index}`, rooms, nights, booker.customerId, viewer));
        const read = await takenNightsIn(tx, locationId, input.arrival, input.departure);
        const placements = placeLines(lines, nights, read, rooms);
        for (const placement of placements.values()) await applyMoves(tx, placement.moves);
        const number = await nextDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: hotelReservations.number }, tx });
        await tx.insert(hotelReservations).values({
          _id: reservationId,
          number,
          locationId,
          status,
          source: input.source ?? "walk_in",
          sourceRef: textOrNull(input.sourceRef),
          bookerCustomerId: booker.customerId,
          bookerName: booker.name,
          bookerPhone: booker.phone,
          bookerEmail: booker.email,
          groupName: textOrNull(input.groupName),
          arrival: input.arrival,
          departure: input.departure,
          nights: nights.length,
          holdUntil: status === "hold" ? new Date(now.getTime() + settings.holdHours * 3_600_000) : null,
          confirmedAt: status === "confirmed" ? now : null,
          specialRequests: textOrNull(input.specialRequests),
          note: textOrNull(input.note),
          clientRequestId: input.clientRequestId ?? null,
          agentId,
          policy,
          createdBy: actorOf(viewer),
        });
        await tx.insert(hotelReservationRooms).values(
          lines.map((line, index) => ({
            _id: line.lineId,
            reservationId,
            roomTypeId: line.roomTypeId,
            ratePlanId: line.pricing.plan?._id ?? null,
            mealPlan: line.pricing.plan?.mealPlan ?? "room_only",
            adults: line.people.adults,
            children: line.people.children,
            extraBeds: line.people.extraBeds,
            roomPinned: Boolean(line.pinnedRoomId),
            roomAssigned: Boolean(line.pinnedRoomId),
            nightlyRateOverride: line.override,
            guestId: line.guestId,
            sortOrder: index,
          })),
        );
        for (const line of lines) await insertNights(tx, { reservationId, lineId: line.lineId, locationId }, line, placements.get(line.lineId)!, nights, settings);
        const primaries = lines.filter((line) => line.guestId);
        if (primaries.length) {
          const seen = new Set<string>();
          await tx.insert(hotelReservationGuests).values(
            primaries
              .filter((line) => (seen.has(line.guestId!) ? false : (seen.add(line.guestId!), true)))
              .map((line) => ({ reservationId, reservationRoomId: line.lineId, guestId: line.guestId!, kind: "adult" as const, isPrimary: true })),
          );
        }
        await retotal(tx, reservationId);
        await event(tx, reservationId, "created", viewer, { status, arrival: input.arrival, departure: input.departure, rooms: lines.length });
        if (input.afterWrite) await input.afterWrite(tx, reservationId);
      } catch (error) {
        retryOnNightClash(error);
      }
    });
  } catch (error) {
    if (input.clientRequestId && uniqueViolationConstraint(error) === REQUEST_KEY) {
      const made = await byRequestKey(input.clientRequestId);
      if (made) return readReservation(made, viewer);
    }
    throw error;
  }
  return readReservation(reservationId, viewer);
}

/**
 * Runs a change of one booking in a transaction: the row locked, the branch and the `version` checked (409 when stale),
 * a night clash retried. The answer is the booking afterwards.
 */
async function changeReservation(
  label: string,
  id: string,
  viewer: HotelViewer,
  version: number | undefined,
  work: (tx: Tx, row: HotelReservationRow) => Promise<void>,
): Promise<ReservationView> {
  requireHotel(viewer, HOTEL_KEYS.reserve);
  const reservationId = idOrNotFound(id, "Booking not found");
  if (version !== undefined && !wholeIn(version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The booking's version"] });
  await withTransaction(label, async (tx) => {
    try {
      const [row] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1).for("update");
      if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Booking not found");
      if (version !== undefined && version !== row.version) throw new ConflictError("This booking was changed meanwhile: open it again", { version: row.version });
      await work(tx, row);
    } catch (error) {
      retryOnNightClash(error);
    }
  });
  return readReservation(reservationId, viewer);
}

/** BT H2 (D-784): what a closed booking answers; an in-house stay is open only where `inHouse` says so. */
function requireOpen(row: HotelReservationRow, options: { inHouse?: boolean } = {}): void {
  if (row.status === "hold" || row.status === "confirmed") return;
  if (row.status === "in_house" && options.inHouse) return;
  const words: Record<string, string> = {
    cancelled: "This booking is cancelled",
    no_show: "This booking was a no-show",
    in_house: "The guest is in the house: this cannot change now",
    checked_out: "The guest has checked out",
  };
  throw new ConflictError(words[row.status] ?? "This booking cannot change now");
}

/** The room a line's nights sit in when they all sit in one; else the last night's. */
function lineRoom(nights: Array<{ roomId: string; night: string }>): string | null {
  if (!nights.length) return null;
  return [...nights].sort((a, b) => a.night.localeCompare(b.night))[nights.length - 1]!.roomId;
}

async function activeNightsOf(tx: Tx, reservationId: string) {
  return tx.select().from(hotelRoomNights).where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active")));
}

/** New arrival and/or departure for the whole booking (every room of it). */
export async function amendReservation(
  id: string,
  input: { arrival?: string; departure?: string; version?: number; afterWrite?: ((tx: Tx, reservationId: string) => Promise<void>) | null },
  viewer: HotelViewer,
): Promise<ReservationView> {
  return changeReservation("hotel.reservation.amend", id, viewer, input.version, async (tx, row) => {
    requireOpen(row, { inHouse: true });
    const arrival = input.arrival ?? row.arrival;
    // BT H2 (D-784): an in-house stay keeps its arrival and may not end before today.
    if (row.status === "in_house") {
      if (arrival !== row.arrival) throw new ValidationError({ arrival: ["The guest has arrived: the arrival stays"] });
      if (input.departure !== undefined && isDay(input.departure) && input.departure < (await shopToday())) throw new ValidationError({ departure: ["Not before today"] });
    }
    const departure = input.departure ?? row.departure;
    const { problems, add } = problemsBag();
    if (!isDay(arrival)) add("arrival", "A day as YYYY-MM-DD");
    if (!isDay(departure)) add("departure", "A day as YYYY-MM-DD");
    else if (isDay(arrival) && departure <= arrival) add("departure", "After the arrival");
    failIf(problems);
    if (arrival === row.arrival && departure === row.departure) {
      if (input.afterWrite) await input.afterWrite(tx, row._id);
      return;
    }
    const settings = await readHotelSettings(tx);
    if (arrival !== row.arrival && arrival < (await shopToday())) throw new ValidationError({ arrival: ["A booking cannot start in the past"] });
    const nights = nightsOf(arrival, departure);
    if (nights.length > settings.maxStayNights) throw new ValidationError({ departure: [`At most ${settings.maxStayNights} nights`] });
    const now = new Date();
    await releaseExpiredHoldsIn(tx, now, { locationId: row.locationId, fromNight: arrival, toNight: departure, except: row._id });
    const lines = (await tx.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, row._id))).filter((line) => line.status === "active");
    const current = await activeNightsOf(tx, row._id);
    const changes = nightChanges(nightsOf(row.arrival, row.departure), nights);
    // BT H2 (D-784): a night already charged to a folio is never released (reverse its folio line first).
    if (changes.released.length) {
      const releasedIds = current.filter((night) => changes.released.includes(night.night)).map((night) => night._id);
      if (releasedIds.length) {
        const [charged] = await tx.select({ id: hotelFolioLines._id, night: hotelFolioLines.night }).from(hotelFolioLines).where(and(inArray(hotelFolioLines.roomNightId, releasedIds), eq(hotelFolioLines.entry, "charge"))).limit(1);
        if (charged) {
          const [reversed] = await tx.select({ id: hotelFolioLines._id }).from(hotelFolioLines).where(and(eq(hotelFolioLines.ofLineId, charged.id), eq(hotelFolioLines.entry, "reversal"))).limit(1);
          if (!reversed) throw new ConflictError(`The night of ${charged.night ?? ""} is on the folio: reverse it there first`);
        }
      }
    }
    await releaseNights(tx, { reservationId: row._id, nights: changes.released }, "amended");
    if (changes.added.length) {
      if (row.status === "in_house") await requireFolioForNewNights(tx, row._id, lines.map((line) => line._id));
      const rooms = (await branchRooms(tx, row.locationId)).filter((entry) => entry.type.status === "active");
      const read = await takenNightsIn(tx, row.locationId, arrival, departure);
      for (const [index, line] of lines.entries()) {
        const field = `rooms.${index}`;
        const pricing = await pricingFor(tx, { roomTypeId: line.roomTypeId, ratePlanId: line.ratePlanId ?? null, nightlyRate: line.nightlyRateOverride ?? null, bookerCustomerId: row.bookerCustomerId ?? null, nights }, field);
        const own = current.filter((night) => night.reservationRoomId === line._id && !changes.released.includes(night.night));
        const roomId = lineRoom(own.length ? own : current.filter((night) => night.reservationRoomId === line._id));
        const people = { adults: line.adults, children: line.children, extraBeds: line.extraBeds };
        let placement: Placement;
        if ((line.roomAssigned || line.roomPinned) && roomId) {
          const entry = rooms.find((candidate) => candidate.room._id === roomId);
          if (!entry) throw new ConflictError("This booking's room is no longer bookable: assign another room first", { field });
          placement = placeInRoom(entry, changes.added, read, rooms, field);
        } else {
          placement = placeByType(pricing.type, changes.added, read, rooms, roomId, field);
        }
        await applyMoves(tx, placement.moves);
        await insertNights(tx, { reservationId: row._id, lineId: line._id, locationId: row.locationId }, { roomTypeId: line.roomTypeId, pricing, people, override: line.nightlyRateOverride ?? null }, placement, changes.added, settings);
      }
    }
    await retotal(tx, row._id, { arrival, departure, nights: nights.length }, row.version + 1);
    await event(tx, row._id, "amended", viewer, { from: { arrival: row.arrival, departure: row.departure }, to: { arrival, departure }, released: changes.released, added: changes.added });
    if (input.afterWrite) await input.afterWrite(tx, row._id);
  });
}

/** Adds a room to a booking (a group grows), for the booking's nights. */
export async function addReservationRoom(id: string, input: ReservationRoomInput & { version?: number }, viewer: HotelViewer): Promise<ReservationView> {
  const { problems, add } = problemsBag();
  roomLineProblems(input, "room", add);
  failIf(problems);
  return changeReservation("hotel.reservation.addRoom", id, viewer, input.version, async (tx, row) => {
    requireOpen(row);
    const lines = await tx.select({ id: hotelReservationRooms._id, sortOrder: hotelReservationRooms.sortOrder, status: hotelReservationRooms.status }).from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, row._id));
    if (lines.filter((line) => line.status === "active").length >= 50) throw new ValidationError({ room: ["At most 50 rooms in one booking"] });
    const settings = await readHotelSettings(tx);
    const nights = nightsOf(row.arrival, row.departure);
    await releaseExpiredHoldsIn(tx, new Date(), { locationId: row.locationId, fromNight: row.arrival, toNight: row.departure, except: row._id });
    const rooms = (await branchRooms(tx, row.locationId)).filter((entry) => entry.type.status === "active");
    const line = await planLine(tx, input, "room", rooms, nights, row.bookerCustomerId ?? null, viewer);
    const read = await takenNightsIn(tx, row.locationId, row.arrival, row.departure);
    const placement = placeLines([line], nights, read, rooms).get(line.lineId)!;
    await applyMoves(tx, placement.moves);
    await tx.insert(hotelReservationRooms).values({
      _id: line.lineId,
      reservationId: row._id,
      roomTypeId: line.roomTypeId,
      ratePlanId: line.pricing.plan?._id ?? null,
      mealPlan: line.pricing.plan?.mealPlan ?? "room_only",
      adults: line.people.adults,
      children: line.people.children,
      extraBeds: line.people.extraBeds,
      roomPinned: Boolean(line.pinnedRoomId),
      roomAssigned: Boolean(line.pinnedRoomId),
      nightlyRateOverride: line.override,
      guestId: line.guestId,
      sortOrder: Math.max(-1, ...lines.map((entry) => entry.sortOrder)) + 1,
    });
    await insertNights(tx, { reservationId: row._id, lineId: line.lineId, locationId: row.locationId }, line, placement, nights, settings);
    if (line.guestId) {
      const [already] = await tx.select({ id: hotelReservationGuests._id }).from(hotelReservationGuests).where(and(eq(hotelReservationGuests.reservationId, row._id), eq(hotelReservationGuests.guestId, line.guestId), eq(hotelReservationGuests.status, "active"))).limit(1);
      if (!already) await tx.insert(hotelReservationGuests).values({ reservationId: row._id, reservationRoomId: line.lineId, guestId: line.guestId, kind: "adult", isPrimary: true });
    }
    await retotal(tx, row._id, {}, row.version + 1);
    await event(tx, row._id, "room_added", viewer, { lineId: line.lineId, roomTypeId: line.roomTypeId, roomId: line.pinnedRoomId });
  });
}

/** Takes one room out of a group booking (its nights released); the last room is cancelled with the booking instead. */
export async function cancelReservationRoom(id: string, lineId: string, input: { version?: number }, viewer: HotelViewer): Promise<ReservationView> {
  const target = idOrNotFound(lineId, "Room of the booking not found");
  return changeReservation("hotel.reservation.cancelRoom", id, viewer, input.version, async (tx, row) => {
    requireOpen(row);
    const lines = await tx.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, row._id));
    const line = lines.find((entry) => entry._id === target);
    if (!line || line.status !== "active") throw new NotFoundError("Room of the booking not found");
    if (lines.filter((entry) => entry.status === "active").length === 1) throw new ConflictError("This is the booking's only room: cancel the booking instead");
    await releaseNights(tx, { reservationId: row._id, lineId: line._id }, "room_cancelled");
    await tx.update(hotelReservationRooms).set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() }).where(eq(hotelReservationRooms._id, line._id));
    await tx.update(hotelReservationGuests).set({ status: "void", updatedAt: new Date() }).where(and(eq(hotelReservationGuests.reservationRoomId, line._id), eq(hotelReservationGuests.status, "active")));
    await retotal(tx, row._id, {}, row.version + 1);
    await event(tx, row._id, "room_cancelled", viewer, { lineId: line._id });
  });
}

/**
 * The desk assigns a room to one room of a booking: every active night of it moves into that room (another type: an
 * upgrade or a change, the posted rates kept). Another booking's unassigned nights in that room move to another free room
 * of their type; an assigned one refuses (409 naming the night).
 */
export async function assignReservationRoom(id: string, lineId: string, input: { roomId: string; version?: number; reason?: string | null }, viewer: HotelViewer): Promise<ReservationView> {
  // HC lane C (D-812, HC-15): a move during the stay says why (kept in the booking's history).
  const reason = clean(input.reason).slice(0, 300) || null;
  const target = idOrNotFound(lineId, "Room of the booking not found");
  if (!isId(input.roomId)) throw new ValidationError({ roomId: ["Pick the room"] });
  const roomId = input.roomId.toLowerCase();
  return changeReservation("hotel.reservation.assign", id, viewer, input.version, async (tx, row) => {
    requireOpen(row, { inHouse: true });
    const [line] = await tx.select().from(hotelReservationRooms).where(and(eq(hotelReservationRooms._id, target), eq(hotelReservationRooms.reservationId, row._id))).limit(1);
    if (!line || line.status !== "active") throw new NotFoundError("Room of the booking not found");
    const rooms = (await branchRooms(tx, row.locationId)).filter((entry) => entry.type.status === "active");
    const entry = rooms.find((candidate) => candidate.room._id === roomId);
    if (!entry) throw new ValidationError({ roomId: ["This room is not one of the branch's rooms"] });
    const limits = { maxAdults: entry.room.maxAdults ?? entry.type.maxAdults, maxChildren: entry.room.maxChildren ?? entry.type.maxChildren, maxExtraBeds: entry.type.maxExtraBeds };
    const fits = occupancyProblem({ adults: line.adults, children: line.children, extraBeds: line.extraBeds }, limits);
    if (fits) throw new ValidationError({ roomId: [fits] });
    // BT H2 (D-784): during the stay only tonight and the nights after move; the nights slept stay in their room.
    const today = row.status === "in_house" ? await shopToday() : null;
    const own = (await activeNightsOf(tx, row._id)).filter((night) => night.reservationRoomId === line._id && (today === null || night.night >= today));
    if (!own.length) throw new ConflictError(today ? "No night of this room is left to move" : "This room of the booking holds no nights");
    await releaseExpiredHoldsIn(tx, new Date(), { locationId: row.locationId, fromNight: row.arrival, toNight: row.departure, except: row._id });
    // The line's nights leave their rooms first (released, `moved`), so the rooms they free can take another booking's
    // unassigned nights out of the way (a swap); then new rows hold them in the room, with the same posted rates.
    await tx
      .update(hotelRoomNights)
      .set({ status: "released", releasedAt: new Date(), releaseReason: "moved", updatedAt: new Date() })
      .where(inArray(hotelRoomNights._id, own.map((night) => night._id)));
    const read = await takenNightsIn(tx, row.locationId, row.arrival, row.departure);
    const nights = own.map((night) => night.night).sort();
    const placement = placeInRoom(entry, nights, read, rooms, "roomId");
    await applyMoves(tx, placement.moves);
    await tx.insert(hotelRoomNights).values(
      own.map((night) => ({
        _id: newId(),
        reservationId: row._id,
        reservationRoomId: line._id,
        roomTypeId: entry.room.roomTypeId,
        roomId,
        locationId: row.locationId,
        night: night.night,
        ratePlanId: night.ratePlanId ?? null,
        priceSource: night.priceSource,
        rate: night.rate,
        extraAdults: night.extraAdults,
        extraChildren: night.extraChildren,
        extraBeds: night.extraBeds,
        amount: night.amount,
      })),
    );
    await tx.update(hotelReservationRooms).set({ roomAssigned: true, roomTypeId: entry.room.roomTypeId, updatedAt: new Date() }).where(eq(hotelReservationRooms._id, line._id));
    await tx.update(hotelReservations).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, today ? "room_moved" : "room_assigned", viewer, { lineId: line._id, roomId, number: entry.room.number, typeChanged: entry.room.roomTypeId !== line.roomTypeId, moved: placement.moves.length, ...(today ? { from: today } : {}), ...(reason ? { reason } : {}) });
  });
}

/** A hold becomes a confirmed booking (its nights kept; a hold already freed is refused). */
export async function confirmReservation(id: string, input: { version?: number }, viewer: HotelViewer): Promise<ReservationView> {
  return changeReservation("hotel.reservation.confirm", id, viewer, input.version, async (tx, row) => {
    if (row.status === "confirmed") return;
    if (row.status !== "hold") throw new ConflictError(row.status === "cancelled" ? "This booking is cancelled" : "This booking was a no-show");
    const [nights] = await tx.select({ count: sql<number>`count(*)::int` }).from(hotelRoomNights).where(and(eq(hotelRoomNights.reservationId, row._id), eq(hotelRoomNights.status, "active")));
    if (!nights || nights.count === 0) throw new ConflictError("This hold has lost its rooms: book again");
    await tx.update(hotelReservations).set({ status: "confirmed", holdUntil: null, confirmedAt: new Date(), version: row.version + 1, updatedAt: new Date() }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, "confirmed", viewer);
  });
}

/**
 * Cancels a booking with a reason; its nights are freed. HC lane C (D-812, HC-11): with `policy` (the desk's cancel), the
 * booking's cancellation policy is applied in the same transaction (stay-policy.ts `applyStayPolicyIn`: the fee kept from the
 * advance on the folio, what is left to give back or to collect); `policy.fee` is the desk's own figure. A channel's
 * cancellation passes none (the channel keeps its own fee).
 */
export async function cancelReservation(
  id: string,
  input: { reason: string; version?: number; afterWrite?: ((tx: Tx, reservationId: string) => Promise<void>) | null; policy?: { fee?: number | null } | null },
  viewer: HotelViewer,
): Promise<ReservationView> {
  const reason = clean(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say why the booking is cancelled"] });
  if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });
  return changeReservation("hotel.reservation.cancel", id, viewer, input.version, async (tx, row) => {
    requireOpen(row);
    const now = new Date();
    const settled = input.policy ? await applyStayPolicyIn(tx, row, "cancel", { fee: input.policy.fee ?? null, actorId: actorOf(viewer), at: now }) : null;
    await releaseNights(tx, { reservationId: row._id }, "cancelled");
    await tx.update(hotelReservations).set({ status: "cancelled", cancelledAt: now, cancelledBy: actorOf(viewer), cancelReason: reason, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, "cancelled", viewer, { reason, from: row.status, ...(settled ? { fee: settled.fee, settlementId: settled.settlementId } : {}) });
    if (input.afterWrite) await input.afterWrite(tx, row._id);
  });
}

/**
 * The guest did not come: from the arrival day on, the booking is a no-show and its nights are freed. HC lane C (D-812,
 * HC-11): the booking's no-show policy is applied in the same transaction (stay-policy.ts `applyStayPolicyIn`), for the desk
 * and the night audit alike; the money left to give back or to collect is settled after the commit
 * (money/cancel-refund.ts `noShowWithAdvance` at the desk; the audit's waits on the refund-pending list).
 */
export async function markNoShow(id: string, input: { version?: number }, viewer: HotelViewer): Promise<ReservationView> {
  return changeReservation("hotel.reservation.noShow", id, viewer, input.version, async (tx, row) => {
    requireOpen(row);
    if ((await shopToday()) < row.arrival) throw new ConflictError("A booking is a no-show only from its arrival day");
    const now = new Date();
    const settled = await applyStayPolicyIn(tx, row, "no_show", { actorId: actorOf(viewer), at: now });
    await releaseNights(tx, { reservationId: row._id }, "no_show");
    await tx.update(hotelReservations).set({ status: "no_show", noShowAt: now, noShowBy: actorOf(viewer), version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, "no_show", viewer, settled.settlementId ? { fee: settled.fee, settlementId: settled.settlementId } : {});
  });
}

/**
 * HC lane C (D-812, HC-06): the travel agent, company or OTA a booking came through, set or changed until check-out (null:
 * none). Its commission accrues at check-out on the agent then set.
 */
export async function setReservationAgent(id: string, input: { agentId: string | null; version?: number }, viewer: HotelViewer): Promise<ReservationView> {
  if (input.agentId !== null && !isId(input.agentId)) throw new ValidationError({ agentId: ["Pick the agent"] });
  const agentId = input.agentId ? input.agentId.toLowerCase() : null;
  return changeReservation("hotel.reservation.agent", id, viewer, input.version, async (tx, row) => {
    requireOpen(row, { inHouse: true });
    if ((row.agentId ?? null) === agentId) return;
    if (agentId) {
      const [agent] = await tx.select({ id: hotelAgents._id, status: hotelAgents.status }).from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1);
      if (!agent || agent.status !== "active") throw new ValidationError({ agentId: ["Agent not found"] });
    }
    await tx.update(hotelReservations).set({ agentId, version: row.version + 1, updatedAt: new Date() }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, "agent_changed", viewer, { from: row.agentId ?? null, to: agentId });
  });
}

export interface ReservationGuestInput {
  guestId: string;
  reservationRoomId?: string | null;
  kind?: HotelGuestKind;
  isPrimary?: boolean;
}

/** The staying guests of a booking, replaced whole; a room's primary guest becomes that room's guest. */
export async function setReservationGuests(id: string, input: { guests: ReservationGuestInput[]; version?: number; acceptOverlap?: boolean }, viewer: HotelViewer): Promise<ReservationView> {
  const { problems, add } = problemsBag();
  if (!Array.isArray(input.guests) || input.guests.length > 200) add("guests", "At most 200 guests");
  else
    input.guests.forEach((guest, index) => {
      if (!isId(guest.guestId)) add(`guests.${index}.guestId`, "Pick the guest");
      if (guest.reservationRoomId !== undefined && guest.reservationRoomId !== null && !isId(guest.reservationRoomId)) add(`guests.${index}.reservationRoomId`, "Pick the room");
      if (guest.kind !== undefined && guest.kind !== "adult" && guest.kind !== "child") add(`guests.${index}.kind`, "Adult or child");
    });
  failIf(problems);
  const guests = input.guests.map((guest) => ({ guestId: guest.guestId.toLowerCase(), reservationRoomId: guest.reservationRoomId ? guest.reservationRoomId.toLowerCase() : null, kind: guest.kind ?? ("adult" as const), isPrimary: guest.isPrimary === true }));
  if (new Set(guests.map((guest) => guest.guestId)).size !== guests.length) throw new ValidationError({ guests: ["The same guest twice"] });
  return changeReservation("hotel.reservation.guests", id, viewer, input.version, async (tx, row) => {
    requireOpen(row, { inHouse: true });
    const lines: HotelReservationRoomRow[] = await tx.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, row._id));
    const lineIds = new Set(lines.filter((line) => line.status === "active").map((line) => line._id));
    for (const [index, guest] of guests.entries()) if (guest.reservationRoomId && !lineIds.has(guest.reservationRoomId)) throw new ValidationError({ [`guests.${index}.reservationRoomId`]: ["Not a room of this booking"] });
    if (guests.length) {
      const found = await tx.select({ id: hotelGuests._id, status: hotelGuests.status }).from(hotelGuests).where(inArray(hotelGuests._id, guests.map((guest) => guest.guestId)));
      const active = new Set(found.filter((guest) => guest.status === "active").map((guest) => guest.id));
      const missing = guests.findIndex((guest) => !active.has(guest.guestId));
      if (missing >= 0) throw new ValidationError({ [`guests.${missing}.guestId`]: ["Guest not found"] });
      // Hotel port T2 (B15): a guest newly added who stays in another open booking on any of these nights is added only when
      // the desk confirms (`acceptOverlap`); the guests already on this booking are not asked again.
      if (input.acceptOverlap !== true) {
        const kept = await tx.select({ guestId: hotelReservationGuests.guestId }).from(hotelReservationGuests).where(and(eq(hotelReservationGuests.reservationId, row._id), eq(hotelReservationGuests.status, "active")));
        const added = guests.map((guest) => guest.guestId).filter((guestId) => !kept.some((entry) => entry.guestId === guestId));
        if (added.length) {
          const [clash] = await tx
            .select({ name: hotelGuests.fullName, number: hotelReservations.number })
            .from(hotelReservationGuests)
            .innerJoin(hotelReservations, eq(hotelReservations._id, hotelReservationGuests.reservationId))
            .innerJoin(hotelGuests, eq(hotelGuests._id, hotelReservationGuests.guestId))
            .where(
              and(
                inArray(hotelReservationGuests.guestId, added),
                eq(hotelReservationGuests.status, "active"),
                ne(hotelReservations._id, row._id),
                inArray(hotelReservations.status, ["hold", "confirmed", "in_house"]),
                lt(hotelReservations.arrival, row.departure),
                gt(hotelReservations.departure, row.arrival),
              ),
            )
            .limit(1);
          if (clash) throw new ValidationError({ acceptOverlap: [`${clash.name} already stays in ${clash.number} on some of these nights`] });
        }
      }
    }
    // One primary per room (the first named), and per booking when no room is said.
    const primaryOf = new Map<string, string>();
    for (const guest of guests) if (guest.isPrimary && !primaryOf.has(guest.reservationRoomId ?? "")) primaryOf.set(guest.reservationRoomId ?? "", guest.guestId);
    const now = new Date();
    await tx.update(hotelReservationGuests).set({ status: "void", updatedAt: now }).where(and(eq(hotelReservationGuests.reservationId, row._id), eq(hotelReservationGuests.status, "active")));
    if (guests.length) {
      await tx.insert(hotelReservationGuests).values(guests.map((guest) => ({ reservationId: row._id, reservationRoomId: guest.reservationRoomId, guestId: guest.guestId, kind: guest.kind, isPrimary: primaryOf.get(guest.reservationRoomId ?? "") === guest.guestId })));
    }
    for (const line of lines.filter((entry) => entry.status === "active")) {
      const primary = primaryOf.get(line._id) ?? null;
      if (primary !== (line.guestId ?? null)) await tx.update(hotelReservationRooms).set({ guestId: primary, updatedAt: now }).where(eq(hotelReservationRooms._id, line._id));
    }
    await tx.update(hotelReservations).set({ version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await event(tx, row._id, "guests_changed", viewer, { guests: guests.length });
  });
}

/** Whether a member may type a room's rate (the booking form shows the field). */
export const mayOverrideRate = (viewer: Pick<HotelViewer, "permissions">) => mayHotel(viewer, HOTEL_KEYS.rateOverride);
