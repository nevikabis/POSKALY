import { and, asc, desc, eq, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelGuests,
  hotelLostItemEvents,
  hotelLostItems,
  hotelRooms,
  locations,
  users as staff,
  HOTEL_LOST_ITEM_CATEGORIES,
  type HotelLostItemCategory,
  type HotelLostItemEventKind,
  type HotelLostItemStatus,
  type HotelSignatureJson,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { nextDocumentNumber } from "../../numbering";
import { auditOf, HOTEL_OPS_KEYS, hotelOpsSettings, LOST_FOUND_READERS, requireOps, type HotelOpsActor } from "../housekeeping/ops-access";
import { clean, failIf, idOrNotFound, isId, problemsBag, requireBranch, shopToday, textOrNull } from "../hotel-access";
import { daysToKeep, itemMoves, keepUntil, signatureProblems, type SignatureInput } from "./lost-found-rules";

/**
 * BT Wave 2 Lane H3 (D-785): a hotel's lost and found.
 *
 * An item found is recorded (`LF-000001`, numbered inside the transaction; a request key makes a retry answer the same item):
 * the room or the place it was found, what it is, who found it (a member of staff, or a name), a photo's stored key, where it is
 * kept and who holds it; it may go from `found day + keep days` (Hotel → Lost and found settings, 90 to start), fixed when it is
 * recorded. Its custody is append-only (`hotel_lost_item_events`): found, moved (another spot or holder), returned (to the guest,
 * who signs: drawn or typed), disposed or donated (only once the keep days are over, with a note). Never deleted. `hotel.lost_found`
 * writes; whoever reads the hotel reads. Another branch's item is 404. Every write is audited (`hotelLostItem`).
 */

export interface LostItemView {
  id: string;
  number: string;
  locationId: string;
  locationName: string | null;
  roomId: string | null;
  roomNumber: string | null;
  place: string | null;
  description: string;
  category: HotelLostItemCategory;
  foundAt: string;
  foundDay: string;
  foundBy: string | null;
  foundByName: string | null;
  photoKey: string | null;
  storageSpot: string | null;
  holderId: string | null;
  holderName: string | null;
  keepUntil: string;
  /** Days until it may go (0 or less: it may go now), against the shop's today. */
  daysToKeep: number;
  reservationId: string | null;
  status: HotelLostItemStatus;
  returnedAt: string | null;
  returnedTo: string | null;
  returnedToPhone: string | null;
  returnedToGuestId: string | null;
  signature: { signerName: string; typed: boolean; signedAt: string; png: string | null } | null;
  closedAt: string | null;
  closeNote: string | null;
  can: { move: boolean; giveBack: boolean; letGo: boolean };
}

export interface LostItemEventView {
  id: string;
  kind: HotelLostItemEventKind;
  fromSpot: string | null;
  toSpot: string | null;
  fromHolderId: string | null;
  toHolderId: string | null;
  note: string | null;
  by: string | null;
  byName: string | null;
  at: string;
}

export interface LostItemDetail extends LostItemView {
  custody: LostItemEventView[];
}

type ItemRow = typeof hotelLostItems.$inferSelect;

async function itemViews(where: SQL | undefined, limit: number, today: string): Promise<LostItemView[]> {
  const rows = await db
    .select({ item: hotelLostItems, locationName: locations.name, roomNumber: hotelRooms.number, holderName: staff.name })
    .from(hotelLostItems)
    .leftJoin(locations, eq(locations._id, hotelLostItems.locationId))
    .leftJoin(hotelRooms, eq(hotelRooms._id, hotelLostItems.roomId))
    .leftJoin(staff, eq(staff.id, hotelLostItems.holderId))
    .where(where)
    .orderBy(desc(hotelLostItems._id))
    .limit(limit);
  return rows.map(({ item, locationName, roomNumber, holderName }) => ({
    id: String(item._id),
    number: item.number,
    locationId: String(item.locationId),
    locationName: locationName ?? null,
    roomId: item.roomId ? String(item.roomId) : null,
    roomNumber: roomNumber ?? null,
    place: item.place ?? null,
    description: item.description,
    category: item.category,
    foundAt: item.foundAt.toISOString(),
    foundDay: item.foundDay,
    foundBy: item.foundBy ? String(item.foundBy) : null,
    foundByName: item.foundByName ?? null,
    photoKey: item.photoKey ?? null,
    storageSpot: item.storageSpot ?? null,
    holderId: item.holderId ? String(item.holderId) : null,
    holderName: holderName ?? null,
    keepUntil: item.keepUntil,
    daysToKeep: daysToKeep(item.keepUntil, today),
    reservationId: item.reservationId ? String(item.reservationId) : null,
    status: item.status,
    returnedAt: item.returnedAt ? item.returnedAt.toISOString() : null,
    returnedTo: item.returnedTo ?? null,
    returnedToPhone: item.returnedToPhone ?? null,
    returnedToGuestId: item.returnedToGuestId ? String(item.returnedToGuestId) : null,
    signature: item.returnSignature ? { signerName: item.returnSignature.signerName, typed: item.returnSignature.typed === true, signedAt: item.returnSignature.signedAt, png: item.returnSignature.png ?? null } : null,
    closedAt: item.closedAt ? item.closedAt.toISOString() : null,
    closeNote: item.closeNote ?? null,
    can: itemMoves(item.status, item.keepUntil, today),
  }));
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────

export interface LostItemQuery {
  locationId?: string | null;
  status?: HotelLostItemStatus | null;
  q?: string | null;
  /** Only stored items whose keep days are over. */
  dueToGo?: boolean;
  limit?: number;
  cursor?: string | null;
}

/** Items newest first, a page at a time (`cursor`: the last item's id of the page before). */
export async function findLostItems(query: LostItemQuery, viewer: HotelOpsActor): Promise<{ items: LostItemView[]; nextCursor: string | null }> {
  requireOps(viewer, LOST_FOUND_READERS);
  const today = await shopToday();
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 200);
  const conditions: SQL[] = [];
  if (query.locationId) {
    const locationId = idOrNotFound(query.locationId, "Branch not found");
    requireBranch(viewer, locationId);
    conditions.push(eq(hotelLostItems.locationId, locationId));
  } else if (viewer.scope.locationIds !== null) {
    conditions.push(inArray(hotelLostItems.locationId, viewer.scope.locationIds.length ? [...viewer.scope.locationIds] : ["000000000000000000000000"]));
  }
  if (query.status) conditions.push(eq(hotelLostItems.status, query.status));
  if (query.dueToGo) conditions.push(and(eq(hotelLostItems.status, "stored"), lt(hotelLostItems.keepUntil, keepUntil(today, 1)))!);
  const q = clean(query.q);
  if (q) {
    const pattern = `%${q.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    conditions.push(or(ilike(hotelLostItems.number, pattern), ilike(hotelLostItems.description, pattern), ilike(hotelLostItems.place, pattern), ilike(hotelLostItems.returnedTo, pattern))!);
  }
  if (query.cursor && isId(query.cursor)) conditions.push(lt(hotelLostItems._id, query.cursor.toLowerCase()));
  const rows = await itemViews(conditions.length ? and(...conditions) : undefined, limit + 1, today);
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
}

export async function readLostItem(itemId: string, viewer: HotelOpsActor): Promise<LostItemDetail> {
  requireOps(viewer, LOST_FOUND_READERS);
  const id = idOrNotFound(itemId, "Item not found");
  const [item] = await itemViews(eq(hotelLostItems._id, id), 1, await shopToday());
  if (!item || !canAccessLocation(viewer.scope, item.locationId)) throw new NotFoundError("Item not found");
  const events = await db
    .select({ event: hotelLostItemEvents, byName: staff.name })
    .from(hotelLostItemEvents)
    .leftJoin(staff, eq(staff.id, hotelLostItemEvents.by))
    .where(eq(hotelLostItemEvents.itemId, id))
    .orderBy(asc(hotelLostItemEvents.createdAt));
  return {
    ...item,
    custody: events.map(({ event, byName }) => ({
      id: String(event._id),
      kind: event.kind,
      fromSpot: event.fromSpot ?? null,
      toSpot: event.toSpot ?? null,
      fromHolderId: event.fromHolderId ? String(event.fromHolderId) : null,
      toHolderId: event.toHolderId ? String(event.toHolderId) : null,
      note: event.note ?? null,
      by: event.by ? String(event.by) : null,
      byName: byName ?? null,
      at: event.createdAt.toISOString(),
    })),
  };
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────

export interface FoundInput {
  locationId: string;
  roomId?: string | null;
  place?: string | null;
  description: string;
  category?: HotelLostItemCategory;
  foundAt?: string | null;
  foundBy?: string | null;
  foundByName?: string | null;
  photoKey?: string | null;
  storageSpot?: string | null;
  holderId?: string | null;
  reservationId?: string | null;
  requestKey?: string | null;
}

export function foundProblems(input: FoundInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!isId(input.locationId)) add("locationId", "Pick the branch");
  if (input.roomId && !isId(input.roomId)) add("roomId", "Room not found");
  if (!input.roomId && !clean(input.place)) add("place", "Say where it was found: a room or a place");
  if (clean(input.place).length > 120) add("place", "At most 120 characters");
  const description = clean(input.description);
  if (!description) add("description", "Say what was found");
  else if (description.length > 500) add("description", "At most 500 characters");
  if (input.category !== undefined && !(HOTEL_LOST_ITEM_CATEGORIES as readonly string[]).includes(input.category)) add("category", "Pick a kind");
  if (input.foundAt && Number.isNaN(Date.parse(input.foundAt))) add("foundAt", "A date and time");
  if (input.foundAt && Date.parse(input.foundAt) > Date.now() + 5 * 60_000) add("foundAt", "Not in the future");
  if (input.foundBy && !isId(input.foundBy)) add("foundBy", "Not one of the staff");
  if (clean(input.foundByName).length > 160) add("foundByName", "At most 160 characters");
  if (clean(input.photoKey).length > 500) add("photoKey", "At most 500 characters");
  if (clean(input.storageSpot).length > 160) add("storageSpot", "At most 160 characters");
  if (input.holderId && !isId(input.holderId)) add("holderId", "Not one of the staff");
  if (input.reservationId && !isId(input.reservationId)) add("reservationId", "Booking not found");
  return problems;
}

const userOf = (actor: HotelOpsActor) => (isId(actor.userId) ? actor.userId.toLowerCase() : null);

async function auditItem(tx: Tx, actor: HotelOpsActor, item: Pick<ItemRow, "_id" | "number" | "status">, action: "CREATE" | "UPDATE", step: HotelLostItemEventKind, after: Record<string, unknown> = {}): Promise<void> {
  await audit(auditOf(actor), { action, resource: "hotelLostItem", resourceId: String(item._id), resourceName: item.number, changes: { after: { step, ...after }, summary: `Lost and found ${step}: ${item.number}` } }, { tx });
}

async function staffIn(tx: Tx, id: string | null | undefined, field: string): Promise<string | null> {
  if (!id) return null;
  const [person] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, id.toLowerCase())).limit(1);
  if (!person) throw new ValidationError({ [field]: ["Not one of the staff"] });
  return String(person.id);
}

/** Records an item found (see the module comment). */
export async function recordFoundItem(input: FoundInput, actor: HotelOpsActor): Promise<LostItemDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.lostFound);
  failIf(foundProblems(input));
  const locationId = input.locationId.toLowerCase();
  requireBranch(actor, locationId);
  const requestKey = textOrNull(input.requestKey)?.slice(0, 100) ?? null;
  if (requestKey) {
    const [done] = await db.select({ id: hotelLostItems._id }).from(hotelLostItems).where(eq(hotelLostItems.requestKey, requestKey)).limit(1);
    if (done) return readLostItem(String(done.id), actor);
  }
  const foundAt = input.foundAt ? new Date(Date.parse(input.foundAt)) : new Date();
  const foundDay = await shopToday(foundAt);
  const { lostKeepDays } = await hotelOpsSettings();
  const id = await withTransaction("hotel.lostFound.record", async (tx: Tx) => {
    const [location] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
    if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
    let roomId: string | null = null;
    if (input.roomId) {
      const [room] = await tx.select({ id: hotelRooms._id, locationId: hotelRooms.locationId }).from(hotelRooms).where(eq(hotelRooms._id, input.roomId.toLowerCase())).limit(1);
      if (!room || room.locationId !== locationId) throw new ValidationError({ roomId: ["Room not found at this branch"] });
      roomId = room.id;
    }
    const foundBy = await staffIn(tx, input.foundBy, "foundBy");
    const holderId = (await staffIn(tx, input.holderId, "holderId")) ?? userOf(actor);
    const itemId = newId();
    const number = await nextDocumentNumber({ kind: "hotel-lost-item", prefix: "LF-", seedFrom: { column: hotelLostItems.number }, tx });
    const storageSpot = textOrNull(input.storageSpot);
    await tx.insert(hotelLostItems).values({
      _id: itemId,
      number,
      locationId,
      roomId,
      place: textOrNull(input.place),
      description: clean(input.description),
      category: input.category ?? "other",
      foundAt,
      foundDay,
      foundBy,
      foundByName: textOrNull(input.foundByName),
      photoKey: textOrNull(input.photoKey),
      storageSpot,
      holderId,
      keepUntil: keepUntil(foundDay, lostKeepDays),
      reservationId: input.reservationId ? input.reservationId.toLowerCase() : null,
      status: "stored",
      requestKey,
      createdBy: userOf(actor),
    });
    await tx.insert(hotelLostItemEvents).values({ _id: newId(), itemId, kind: "found", toSpot: storageSpot, toHolderId: holderId, note: textOrNull(input.foundByName), by: userOf(actor) });
    await auditItem(tx, actor, { _id: itemId, number, status: "stored" }, "CREATE", "found", { description: clean(input.description) });
    return itemId;
  });
  return readLostItem(id, actor);
}

async function lockItem(tx: Tx, itemId: string, actor: HotelOpsActor): Promise<ItemRow> {
  const id = idOrNotFound(itemId, "Item not found");
  const [row] = await tx.select().from(hotelLostItems).where(eq(hotelLostItems._id, id)).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Item not found");
  return row;
}

/** A custody change: another storage spot or holder (or both), with a note. */
export async function moveLostItem(itemId: string, input: { storageSpot?: string | null; holderId?: string | null; note?: string | null }, actor: HotelOpsActor): Promise<LostItemDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.lostFound);
  if (input.storageSpot === undefined && input.holderId === undefined) throw new ValidationError({ storageSpot: ["Say where it goes or who takes it"] });
  if (clean(input.storageSpot).length > 160) throw new ValidationError({ storageSpot: ["At most 160 characters"] });
  if (clean(input.note).length > 500) throw new ValidationError({ note: ["At most 500 characters"] });
  if (input.holderId && !isId(input.holderId)) throw new ValidationError({ holderId: ["Not one of the staff"] });
  await withTransaction("hotel.lostFound.move", async (tx: Tx) => {
    const item = await lockItem(tx, itemId, actor);
    if (item.status !== "stored") throw new ConflictError(`The item is ${item.status}`);
    const toSpot = input.storageSpot === undefined ? item.storageSpot : textOrNull(input.storageSpot);
    const toHolder = input.holderId === undefined ? item.holderId : await staffIn(tx, input.holderId, "holderId");
    await tx.update(hotelLostItems).set({ storageSpot: toSpot, holderId: toHolder, updatedAt: new Date() }).where(eq(hotelLostItems._id, item._id));
    await tx.insert(hotelLostItemEvents).values({ _id: newId(), itemId: item._id, kind: "moved", fromSpot: item.storageSpot, toSpot, fromHolderId: item.holderId, toHolderId: toHolder, note: textOrNull(input.note), by: userOf(actor) });
    await auditItem(tx, actor, item, "UPDATE", "moved", { storageSpot: toSpot });
  });
  return readLostItem(itemId, actor);
}

/** Handed back to its owner, who signs (drawn, or the typed name). */
export async function returnLostItem(
  itemId: string,
  input: { returnedTo: string; phone?: string | null; guestId?: string | null; signature: SignatureInput; note?: string | null },
  actor: HotelOpsActor,
): Promise<LostItemDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.lostFound);
  const { problems, add } = problemsBag();
  const returnedTo = clean(input.returnedTo);
  if (!returnedTo) add("returnedTo", "Who takes it back");
  else if (returnedTo.length > 160) add("returnedTo", "At most 160 characters");
  if (clean(input.phone).length > 40) add("phone", "At most 40 characters");
  if (input.guestId && !isId(input.guestId)) add("guestId", "Guest not found");
  for (const [field, messages] of Object.entries(signatureProblems(input.signature))) for (const message of messages) add(field, message);
  failIf(problems);
  await withTransaction("hotel.lostFound.return", async (tx: Tx) => {
    const item = await lockItem(tx, itemId, actor);
    if (item.status !== "stored") throw new ConflictError(`The item is ${item.status}`);
    let guestId: string | null = null;
    if (input.guestId) {
      const [guest] = await tx.select({ id: hotelGuests._id }).from(hotelGuests).where(eq(hotelGuests._id, input.guestId.toLowerCase())).limit(1);
      if (!guest) throw new ValidationError({ guestId: ["Guest not found"] });
      guestId = String(guest.id);
    }
    const now = new Date();
    const png = clean(input.signature.png);
    const signature: HotelSignatureJson = { signerName: clean(input.signature.signerName), signedAt: now.toISOString(), ...(png ? { png } : { typed: true }) };
    await tx
      .update(hotelLostItems)
      .set({ status: "returned", returnedAt: now, returnedTo, returnedToPhone: textOrNull(input.phone), returnedToGuestId: guestId, returnSignature: signature, closedAt: now, closedBy: userOf(actor), closeNote: textOrNull(input.note), updatedAt: now })
      .where(eq(hotelLostItems._id, item._id));
    await tx.insert(hotelLostItemEvents).values({ _id: newId(), itemId: item._id, kind: "returned", fromSpot: item.storageSpot, fromHolderId: item.holderId, note: `To ${returnedTo}`, by: userOf(actor) });
    await auditItem(tx, actor, item, "UPDATE", "returned", { returnedTo });
  });
  return readLostItem(itemId, actor);
}

/** Disposed of or donated, only once the keep days are over (409 before), with a note. */
export async function letGoLostItem(itemId: string, input: { outcome: "disposed" | "donated"; note?: string | null }, actor: HotelOpsActor): Promise<LostItemDetail> {
  requireOps(actor, HOTEL_OPS_KEYS.lostFound);
  if (input.outcome !== "disposed" && input.outcome !== "donated") throw new ValidationError({ outcome: ["Disposed of or donated"] });
  if (clean(input.note).length > 500) throw new ValidationError({ note: ["At most 500 characters"] });
  const today = await shopToday();
  await withTransaction("hotel.lostFound.letGo", async (tx: Tx) => {
    const item = await lockItem(tx, itemId, actor);
    if (item.status !== "stored") throw new ConflictError(`The item is ${item.status}`);
    if (!itemMoves(item.status, item.keepUntil, today).letGo) throw new ConflictError(`Kept until ${item.keepUntil}: it may go from that day`);
    const now = new Date();
    await tx.update(hotelLostItems).set({ status: input.outcome, closedAt: now, closedBy: userOf(actor), closeNote: textOrNull(input.note), updatedAt: now }).where(eq(hotelLostItems._id, item._id));
    await tx.insert(hotelLostItemEvents).values({ _id: newId(), itemId: item._id, kind: input.outcome, fromSpot: item.storageSpot, fromHolderId: item.holderId, note: textOrNull(input.note), by: userOf(actor) });
    await auditItem(tx, actor, item, "UPDATE", input.outcome);
  });
  return readLostItem(itemId, actor);
}
