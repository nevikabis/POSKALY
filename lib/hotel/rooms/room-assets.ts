import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  assetDowntimes,
  assetMaintenanceTickets,
  fixedAssets,
  hotelRoomAssets,
  hotelRoomBlocks,
  hotelRooms,
  locations,
  type HotelRoomBlockSource,
  type HotelRoomBlockStatus,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { warrantiesOf, type WarrantyView } from "../../asset-maintenance/warranties";
import { newId } from "../../ids";
import { requireOps } from "../housekeeping/ops-access";
import { HOTEL_KEYS, HOTEL_READERS, idOrNotFound, isId, shopToday, type HotelViewer } from "../hotel-access";
import { applyDowntimeToRooms, endAssetWindowsOfRoom, openDowntimesOf } from "./room-downtime";

/**
 * BT Wave 2 Lane H3 (D-785): a room's fixed assets and its out-of-order windows.
 *
 * - `linkRoomAsset(roomId, assetId)` (`hotel.setup`): the asset stands in this room (an asset in another room moves: its old
 *   link is voided). Linked while the asset is down, the room is taken out for that downtime at once (or refused over booked
 *   nights). `unlinkRoomAsset` voids the link and ends the windows the asset's downtimes put on the room.
 * - `roomAssets(roomId)`: the room's assets with their warranty (Lane S's tickets say "under warranty" too), whether each is
 *   down now and its open tickets.
 * - `outOfOrderBoard({ locationId })`: every window of the branch's rooms now and to come, by hand or from maintenance, the
 *   refused ones with the bookings in the way and the ticket they came from; a short list (one branch's current windows).
 * - `retryRoomBlock(blockId)` (`hotel.setup`): a refused window tried again once the bookings were moved (its downtime still
 *   open).
 */

export interface RoomAssetView {
  linkId: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  assetStatus: string;
  warranty: WarrantyView | null;
  downNow: boolean;
  openTickets: number;
  linkedAt: string;
}

async function roomInScope(roomId: string, viewer: HotelViewer, executor: Pick<typeof db, "select"> = db) {
  const id = idOrNotFound(roomId, "Room not found");
  const [room] = await executor.select({ _id: hotelRooms._id, locationId: hotelRooms.locationId, number: hotelRooms.number, status: hotelRooms.status }).from(hotelRooms).where(eq(hotelRooms._id, id)).limit(1);
  if (!room || !canAccessLocation(viewer.scope, room.locationId)) throw new NotFoundError("Room not found");
  return room;
}

export async function roomAssets(roomId: string, viewer: HotelViewer): Promise<RoomAssetView[]> {
  requireOps(viewer, HOTEL_READERS);
  const room = await roomInScope(roomId, viewer);
  const rows = await db
    .select({ link: hotelRoomAssets, number: fixedAssets.number, name: fixedAssets.name, status: fixedAssets.status })
    .from(hotelRoomAssets)
    .innerJoin(fixedAssets, eq(fixedAssets._id, hotelRoomAssets.assetId))
    .where(and(eq(hotelRoomAssets.roomId, room._id), eq(hotelRoomAssets.status, "active")))
    .orderBy(asc(fixedAssets.name));
  const ids = rows.map((row) => String(row.link.assetId));
  if (!ids.length) return [];
  const now = new Date();
  const [warranties, down, open] = await Promise.all([
    warrantiesOf(ids),
    db
      .selectDistinct({ assetId: assetDowntimes.assetId })
      .from(assetDowntimes)
      .where(and(inArray(assetDowntimes.assetId, ids), eq(assetDowntimes.status, "open"), sql`${assetDowntimes.startsAt} <= ${now}`, or(sql`${assetDowntimes.endsAt} is null`, sql`${assetDowntimes.endsAt} > ${now}`))),
    db
      .select({ assetId: assetMaintenanceTickets.assetId, count: sql<number>`count(*)::int` })
      .from(assetMaintenanceTickets)
      .where(and(inArray(assetMaintenanceTickets.assetId, ids), eq(assetMaintenanceTickets.status, "open")))
      .groupBy(assetMaintenanceTickets.assetId),
  ]);
  const downSet = new Set(down.map((row) => String(row.assetId)));
  const openBy = new Map(open.map((row) => [String(row.assetId), Number(row.count)]));
  return rows.map((row) => ({
    linkId: String(row.link._id),
    assetId: String(row.link.assetId),
    assetNumber: row.number,
    assetName: row.name,
    assetStatus: row.status,
    warranty: warranties.get(String(row.link.assetId)) ?? null,
    downNow: downSet.has(String(row.link.assetId)),
    openTickets: openBy.get(String(row.link.assetId)) ?? 0,
    linkedAt: row.link.createdAt.toISOString(),
  }));
}

export async function linkRoomAsset(roomId: string, assetId: string, viewer: HotelViewer): Promise<RoomAssetView[]> {
  requireOps(viewer, HOTEL_KEYS.setup);
  const room = await roomInScope(roomId, viewer);
  if (room.status !== "active") throw new ValidationError({ roomId: ["The room is archived"] });
  if (!isId(assetId)) throw new ValidationError({ assetId: ["Asset not found"] });
  const userId = isId(viewer.userId) ? viewer.userId.toLowerCase() : null;
  await withTransaction("hotel.roomAsset.link", async (tx: Tx) => {
    const [asset] = await tx.select({ id: fixedAssets._id, status: fixedAssets.status, locationId: fixedAssets.locationId }).from(fixedAssets).where(eq(fixedAssets._id, assetId.toLowerCase())).limit(1);
    if (!asset || (asset.locationId && !canAccessLocation(viewer.scope, String(asset.locationId)))) throw new ValidationError({ assetId: ["Asset not found"] });
    if (asset.status !== "active") throw new ValidationError({ assetId: [`The asset is ${asset.status}`] });
    if (asset.locationId && String(asset.locationId) !== room.locationId) throw new ValidationError({ assetId: ["The asset belongs to another branch"] });
    const [current] = await tx.select().from(hotelRoomAssets).where(and(eq(hotelRoomAssets.assetId, String(asset.id)), eq(hotelRoomAssets.status, "active"))).for("update").limit(1);
    if (current && String(current.roomId) === room._id) return;
    const now = new Date();
    if (current) {
      await tx.update(hotelRoomAssets).set({ status: "void", voidedAt: now, voidedBy: userId, updatedAt: now }).where(eq(hotelRoomAssets._id, current._id));
      await endAssetWindowsOfRoom(tx, String(current.roomId), String(asset.id), userId);
    }
    await tx.insert(hotelRoomAssets).values({ _id: newId(), roomId: room._id, assetId: String(asset.id), status: "active", createdBy: userId });
    for (const downtime of await openDowntimesOf(tx, String(asset.id), now)) {
      const notes = await applyDowntimeToRooms(tx, { id: String(downtime.id), assetId: String(downtime.assetId), ticketId: downtime.ticketId ? String(downtime.ticketId) : null, startsAt: downtime.startsAt, endsAt: downtime.endsAt, reason: downtime.reason }, userId, room._id);
      if (notes.length) await tx.update(assetDowntimes).set({ notes: sql`${assetDowntimes.notes} || ${JSON.stringify(notes)}::jsonb` }).where(eq(assetDowntimes._id, downtime.id));
    }
  });
  return roomAssets(room._id, viewer);
}

export async function unlinkRoomAsset(roomId: string, assetId: string, viewer: HotelViewer): Promise<RoomAssetView[]> {
  requireOps(viewer, HOTEL_KEYS.setup);
  const room = await roomInScope(roomId, viewer);
  if (!isId(assetId)) throw new NotFoundError("Asset not found");
  const userId = isId(viewer.userId) ? viewer.userId.toLowerCase() : null;
  await withTransaction("hotel.roomAsset.unlink", async (tx: Tx) => {
    const now = new Date();
    const voided = await tx
      .update(hotelRoomAssets)
      .set({ status: "void", voidedAt: now, voidedBy: userId, updatedAt: now })
      .where(and(eq(hotelRoomAssets.roomId, room._id), eq(hotelRoomAssets.assetId, assetId.toLowerCase()), eq(hotelRoomAssets.status, "active")))
      .returning({ id: hotelRoomAssets._id });
    if (!voided.length) throw new NotFoundError("This asset is not in the room");
    await endAssetWindowsOfRoom(tx, room._id, assetId.toLowerCase(), userId);
  });
  return roomAssets(room._id, viewer);
}

// ── The out-of-order board ─────────────────────────────────────────────────────────────────

export interface RoomBlockView {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  locationId: string;
  locationName: string | null;
  source: HotelRoomBlockSource;
  status: HotelRoomBlockStatus;
  fromDay: string | null;
  untilDay: string | null;
  reason: string | null;
  refusal: string | null;
  reservations: string[];
  assetId: string | null;
  assetName: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  technician: string | null;
  downtimeOpen: boolean;
  createdAt: string;
}

async function blockViews(where: ReturnType<typeof and>, limit = 300): Promise<RoomBlockView[]> {
  const rows = await db
    .select({
      block: hotelRoomBlocks,
      roomNumber: hotelRooms.number,
      floor: hotelRooms.floor,
      locationName: locations.name,
      assetName: fixedAssets.name,
      ticketNumber: assetMaintenanceTickets.number,
      technicianName: assetMaintenanceTickets.technicianName,
      downtimeStatus: assetDowntimes.status,
    })
    .from(hotelRoomBlocks)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomBlocks.roomId))
    .leftJoin(locations, eq(locations._id, hotelRoomBlocks.locationId))
    .leftJoin(fixedAssets, eq(fixedAssets._id, hotelRoomBlocks.assetId))
    .leftJoin(assetMaintenanceTickets, eq(assetMaintenanceTickets._id, hotelRoomBlocks.ticketId))
    .leftJoin(assetDowntimes, eq(assetDowntimes._id, hotelRoomBlocks.downtimeId))
    .where(where)
    .orderBy(desc(hotelRoomBlocks.createdAt))
    .limit(limit);
  return rows.map(({ block, roomNumber, floor, locationName, assetName, ticketNumber, technicianName, downtimeStatus }) => ({
    id: String(block._id),
    roomId: String(block.roomId),
    roomNumber,
    floor: floor ?? null,
    locationId: String(block.locationId),
    locationName: locationName ?? null,
    source: block.source,
    status: block.status,
    fromDay: block.fromDay ?? null,
    untilDay: block.untilDay ?? null,
    reason: block.reason ?? null,
    refusal: block.refusal ?? null,
    reservations: block.reservations ?? [],
    assetId: block.assetId ? String(block.assetId) : null,
    assetName: assetName ?? null,
    ticketId: block.ticketId ? String(block.ticketId) : null,
    ticketNumber: ticketNumber ?? null,
    technician: technicianName ?? null,
    downtimeOpen: downtimeStatus === "open",
    createdAt: block.createdAt.toISOString(),
  }));
}

/** The branch's active and refused windows (and those that ended in the last 30 days), newest first. */
export async function outOfOrderBoard(query: { locationId?: string | null }, viewer: HotelViewer): Promise<RoomBlockView[]> {
  requireOps(viewer, HOTEL_READERS);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const conditions = [or(inArray(hotelRoomBlocks.status, ["active", "refused"]), sql`${hotelRoomBlocks.endedAt} >= ${since}`)];
  if (query.locationId) conditions.push(eq(hotelRoomBlocks.locationId, idOrNotFound(query.locationId, "Branch not found")));
  const rows = await blockViews(and(...conditions));
  return rows.filter((row) => canAccessLocation(viewer.scope, row.locationId));
}

/** Tries a refused window again (its downtime still open): taken out now, or refused again with today's bookings. */
export async function retryRoomBlock(blockId: string, viewer: HotelViewer): Promise<RoomBlockView> {
  requireOps(viewer, HOTEL_KEYS.setup);
  const id = idOrNotFound(blockId, "Not found");
  const userId = isId(viewer.userId) ? viewer.userId.toLowerCase() : null;
  const [block] = await db.select().from(hotelRoomBlocks).where(eq(hotelRoomBlocks._id, id)).limit(1);
  if (!block || !canAccessLocation(viewer.scope, block.locationId)) throw new NotFoundError("Not found");
  if (block.status !== "refused" || !block.downtimeId) throw new ConflictError(`This window is ${block.status}`);
  let latestId: string | null = null;
  await withTransaction("hotel.roomBlock.retry", async (tx: Tx) => {
    const [downtime] = await tx.select().from(assetDowntimes).where(eq(assetDowntimes._id, block.downtimeId!)).limit(1);
    if (!downtime || downtime.status !== "open") throw new ConflictError("The downtime is over: nothing to take the room out for");
    const now = new Date();
    await tx.update(hotelRoomBlocks).set({ status: "cancelled", endedAt: now, endedBy: userId, updatedAt: now }).where(eq(hotelRoomBlocks._id, block._id));
    await applyDowntimeToRooms(tx, { id: String(downtime._id), assetId: String(downtime.assetId), ticketId: downtime.ticketId ? String(downtime.ticketId) : null, startsAt: downtime.startsAt, endsAt: downtime.endsAt, reason: downtime.reason }, userId, String(block.roomId));
    const [latest] = await tx.select({ id: hotelRoomBlocks._id }).from(hotelRoomBlocks).where(and(eq(hotelRoomBlocks.downtimeId, block.downtimeId!), eq(hotelRoomBlocks.roomId, block.roomId), inArray(hotelRoomBlocks.status, ["active", "refused"]))).limit(1);
    latestId = latest ? String(latest.id) : null;
  });
  const [view] = await blockViews(and(eq(hotelRoomBlocks._id, latestId ?? id)), 1);
  return view!;
}

/** Today's figure for the board's header: the branch's rooms out of order tonight. */
export async function roomsOutTonight(locationId: string): Promise<number> {
  const today = await shopToday();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(hotelRooms)
    .where(and(eq(hotelRooms.locationId, locationId), eq(hotelRooms.status, "active"), eq(hotelRooms.outOfOrder, true), sql`(${hotelRooms.outOfOrderFrom} is null or ${hotelRooms.outOfOrderFrom} <= ${today})`, sql`(${hotelRooms.outOfOrderUntil} is null or ${hotelRooms.outOfOrderUntil} > ${today})`));
  return Number(row?.count ?? 0);
}
