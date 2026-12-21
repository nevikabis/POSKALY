import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { assetDowntimes, hotelRoomAssets, hotelRoomBlocks, hotelRooms, type DowntimeNote } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { onDowntimeChange, type DowntimeChange } from "../../asset-maintenance/downtime-hooks";
import { isValidId } from "../../ids";
import { shopToday } from "../hotel-access";
import { downtimeNights } from "./room-block-rules";
import { endDowntimeWindowsInTx, takeRoomOutInTx } from "./room-out-of-order";

/**
 * BT Wave 2 Lane H3 (D-785): a room goes out of order when the shared maintenance takes one of its assets down.
 *
 * Registered with the downtime hook registry (`onDowntimeChange`, key `hotel-rooms`) when this module loads (the API's
 * hotel-ops module, the worker's hotel jobs and the tests import it). For a downtime opened on an asset linked to a room
 * (`hotel_room_assets`), the room is taken out for the downtime's nights (room-block-rules.ts `downtimeNights`, in the shop's
 * calendar): refused over nights a booking already holds, as `setRoomState` refuses it. A refusal never stops the ticket: the
 * window is kept `refused` with the bookings' numbers, the downtime keeps a note saying why, and the out-of-order board shows
 * it (move the bookings, then try again: `retryRoomBlock`). When the downtime ends or is cancelled, its windows end and the room
 * comes back unless another window still holds it; a window whose day back has come is ended by the daily job. Technician and
 * cost stay on Lane S's ticket.
 */

const rowUser = (actor: { userId: string }) => (isValidId(actor.userId) ? actor.userId.toLowerCase() : null);

/** The active rooms an asset stands in (one, by the link's unique index; a list for safety). */
async function roomsOfAsset(executor: Executor, assetId: string) {
  return executor
    .select({ _id: hotelRooms._id, locationId: hotelRooms.locationId, number: hotelRooms.number })
    .from(hotelRoomAssets)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomAssets.roomId))
    .where(and(eq(hotelRoomAssets.assetId, assetId), eq(hotelRoomAssets.status, "active"), eq(hotelRooms.status, "active")));
}

/** Takes the downtime's rooms out (the `opened` change, a new link while the asset is down, a retry). Answers the notes. */
export async function applyDowntimeToRooms(tx: Executor, downtime: DowntimeChange["downtime"], userId: string | null, onlyRoomId?: string): Promise<DowntimeNote[]> {
  const rooms = (await roomsOfAsset(tx, downtime.assetId)).filter((room) => !onlyRoomId || room._id === onlyRoomId);
  if (!rooms.length) return [];
  const today = await shopToday();
  const startDay = await shopToday(downtime.startsAt);
  const endDay = downtime.endsAt ? await shopToday(downtime.endsAt) : null;
  const nights = downtimeNights(startDay, endDay);
  const notes: DowntimeNote[] = [];
  for (const room of rooms) {
    const answer = await takeRoomOutInTx(tx, room, { ...nights, reason: `Maintenance: ${downtime.reason}`.slice(0, 300), source: "maintenance", downtimeId: downtime.id, ticketId: downtime.ticketId, assetId: downtime.assetId }, today, userId);
    if (!answer.taken) notes.push({ kind: "hotel_room", text: answer.refusal, refs: answer.reservations });
  }
  return notes;
}

async function onChange(tx: Tx, change: DowntimeChange): Promise<DowntimeNote[] | void> {
  if (change.kind === "opened") return applyDowntimeToRooms(tx, change.downtime, rowUser(change.actor));
  await endDowntimeWindowsInTx(tx, change.downtime.id, change.kind === "cancelled", rowUser(change.actor));
}

onDowntimeChange(onChange, "hotel-rooms");

/** Kept for the boot check and the tests: the listener is registered once this module is loaded. */
export const HOTEL_ROOM_DOWNTIME_LISTENER = "hotel-rooms";

/** The downtimes of an asset still open whose end has not come (a new link takes the room out for them). */
export async function openDowntimesOf(executor: Executor, assetId: string, now: Date = new Date()) {
  return executor
    .select({ id: assetDowntimes._id, assetId: assetDowntimes.assetId, ticketId: assetDowntimes.ticketId, startsAt: assetDowntimes.startsAt, endsAt: assetDowntimes.endsAt, reason: assetDowntimes.reason })
    .from(assetDowntimes)
    .where(and(eq(assetDowntimes.assetId, assetId), eq(assetDowntimes.status, "open"), or(isNull(assetDowntimes.endsAt), gt(assetDowntimes.endsAt, now))));
}

/** The maintenance windows of a room that came from an asset's downtimes (an unlink ends them). */
export async function endAssetWindowsOfRoom(tx: Executor, roomId: string, assetId: string, userId: string | null): Promise<void> {
  const rows = await tx
    .select({ downtimeId: hotelRoomBlocks.downtimeId })
    .from(hotelRoomBlocks)
    .where(and(eq(hotelRoomBlocks.roomId, roomId), eq(hotelRoomBlocks.assetId, assetId), inArray(hotelRoomBlocks.status, ["active", "refused"])));
  for (const downtimeId of new Set(rows.map((row) => row.downtimeId).filter((id): id is string => Boolean(id)))) await endDowntimeWindowsInTx(tx, downtimeId, true, userId);
}
