import { and, asc, eq, gte, inArray, lt, lte } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelReservations, hotelRoomBlocks, hotelRoomNights, hotelRooms, type HotelRoomBlockSource, type HotelRoomRow } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { newId } from "../../ids";
import { hotelInventoryChanged } from "../channels/channel-hooks";
import { refusalText, spanOfWindows } from "./room-block-rules";

/**
 * BT Wave 2 Lane H3 (D-785): a room's out-of-order windows inside a caller's transaction, shared by `setRoomState` (by hand)
 * and the maintenance listener (room-downtime.ts). The room's own fields stay what availability and the calendar read (D-781);
 * each window is also a `hotel_room_blocks` row (the history, the board, the reports). A window over nights a booking holds is
 * refused, as `setRoomState` always refused it: by hand that is a 409, from maintenance a `refused` row naming the bookings.
 */

/** The booked nights of a room from a day on (to `until` when given), with their booking's number; at most 50. */
export async function futureNightsOf(executor: Executor, roomId: string, from: string, until?: string | null): Promise<Array<{ night: string; number: string }>> {
  const conditions = [eq(hotelRoomNights.roomId, roomId), eq(hotelRoomNights.status, "active"), gte(hotelRoomNights.night, from)];
  if (until) conditions.push(lt(hotelRoomNights.night, until));
  return executor
    .select({ night: hotelRoomNights.night, number: hotelReservations.number })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .where(and(...conditions))
    .orderBy(asc(hotelRoomNights.night))
    .limit(50);
}

export interface WindowInput {
  fromDay: string | null;
  untilDay: string | null;
  reason: string | null;
  source: HotelRoomBlockSource;
  downtimeId?: string | null;
  ticketId?: string | null;
  assetId?: string | null;
}

export type TakeOutAnswer = { taken: true; blockId: string } | { taken: false; blockId: string; night: string; reservations: string[]; refusal: string };

/**
 * Takes the room out of order for a window (maintenance's path): refused over booked nights from today on (a `refused` row
 * kept), otherwise an `active` row and the room's fields set to the span of its active windows.
 */
export async function takeRoomOutInTx(executor: Executor, room: Pick<HotelRoomRow, "_id" | "locationId" | "number">, input: WindowInput, today: string, userId: string | null): Promise<TakeOutAnswer> {
  const start = input.fromDay && input.fromDay > today ? input.fromDay : today;
  const clash = input.untilDay !== null && input.untilDay <= today ? [] : await futureNightsOf(executor, room._id, start, input.untilDay);
  const blockId = newId();
  const base = { _id: blockId, roomId: room._id, locationId: room.locationId, source: input.source, downtimeId: input.downtimeId ?? null, ticketId: input.ticketId ?? null, assetId: input.assetId ?? null, fromDay: input.fromDay, untilDay: input.untilDay, reason: input.reason?.slice(0, 300) ?? null, createdBy: userId };
  if (clash.length) {
    const reservations = [...new Set(clash.map((row) => row.number))];
    const refusal = refusalText(room.number, clash[0]!.night, reservations);
    await executor.insert(hotelRoomBlocks).values({ ...base, status: "refused", refusal, reservations }).onConflictDoNothing();
    return { taken: false, blockId, night: clash[0]!.night, reservations, refusal };
  }
  await executor.insert(hotelRoomBlocks).values({ ...base, status: "active" }).onConflictDoNothing();
  await syncRoomWindowInTx(executor, room._id, userId);
  return { taken: true, blockId };
}

/** Writes the room's out-of-order fields from its active windows (none: back in service). */
export async function syncRoomWindowInTx(executor: Executor, roomId: string, userId: string | null): Promise<void> {
  const active = await executor
    .select({ fromDay: hotelRoomBlocks.fromDay, untilDay: hotelRoomBlocks.untilDay, reason: hotelRoomBlocks.reason, createdAt: hotelRoomBlocks.createdAt })
    .from(hotelRoomBlocks)
    .where(and(eq(hotelRoomBlocks.roomId, roomId), eq(hotelRoomBlocks.status, "active")))
    .orderBy(asc(hotelRoomBlocks.createdAt));
  const span = spanOfWindows(active);
  const now = new Date();
  const patch = span
    ? { outOfOrder: true, outOfOrderFrom: span.fromDay, outOfOrderUntil: span.untilDay, outOfOrderReason: active.at(-1)?.reason ?? "Out of order" }
    : { outOfOrder: false, outOfOrderFrom: null, outOfOrderUntil: null, outOfOrderReason: null };
  await executor.update(hotelRooms).set({ ...patch, statusChangedAt: now, statusChangedBy: userId, updatedAt: now }).where(eq(hotelRooms._id, roomId));
  // BT H4 (D-788): a room in or out of service through maintenance moves what the channels sell.
  await hotelInventoryChanged(executor, { roomId });
}

/** The desk put the room out of order by hand: its earlier manual windows end, this one is written (the room's fields are the desk's). */
export async function logManualWindowInTx(executor: Executor, room: Pick<HotelRoomRow, "_id" | "locationId">, window: { fromDay: string | null; untilDay: string | null; reason: string | null }, userId: string | null): Promise<void> {
  const now = new Date();
  await executor
    .update(hotelRoomBlocks)
    .set({ status: "ended", endedAt: now, endedBy: userId, updatedAt: now })
    .where(and(eq(hotelRoomBlocks.roomId, room._id), eq(hotelRoomBlocks.source, "manual"), eq(hotelRoomBlocks.status, "active")));
  await executor.insert(hotelRoomBlocks).values({ _id: newId(), roomId: room._id, locationId: room.locationId, source: "manual", fromDay: window.fromDay, untilDay: window.untilDay, reason: window.reason, status: "active", createdBy: userId });
}

/** The room is back in service by the desk's word: every active window ends (a downtime still open stays the maintenance's). */
export async function endRoomWindowsInTx(executor: Executor, roomId: string, userId: string | null): Promise<void> {
  const now = new Date();
  await executor
    .update(hotelRoomBlocks)
    .set({ status: "ended", endedAt: now, endedBy: userId, updatedAt: now })
    .where(and(eq(hotelRoomBlocks.roomId, roomId), eq(hotelRoomBlocks.status, "active")));
}

/** A downtime ended or was cancelled: its windows end (refused ones are cancelled) and each room's fields follow what is left. */
export async function endDowntimeWindowsInTx(executor: Executor, downtimeId: string, cancelled: boolean, userId: string | null): Promise<string[]> {
  const rows = await executor
    .select({ id: hotelRoomBlocks._id, roomId: hotelRoomBlocks.roomId, status: hotelRoomBlocks.status })
    .from(hotelRoomBlocks)
    .where(and(eq(hotelRoomBlocks.downtimeId, downtimeId), inArray(hotelRoomBlocks.status, ["active", "refused"])));
  if (!rows.length) return [];
  const now = new Date();
  for (const row of rows) {
    const status = row.status === "refused" || cancelled ? "cancelled" : "ended";
    await executor.update(hotelRoomBlocks).set({ status, endedAt: now, endedBy: userId, updatedAt: now }).where(eq(hotelRoomBlocks._id, row.id));
  }
  const rooms = [...new Set(rows.filter((row) => row.status === "active").map((row) => String(row.roomId)))];
  for (const roomId of rooms) await syncRoomWindowInTx(executor, roomId, userId);
  return rooms;
}

/** Windows whose day back has come are ended and their rooms' fields follow (the daily job). Answers the rooms set back. */
export async function endPassedWindows(today: string, executor: Executor = db): Promise<string[]> {
  const passed = await executor
    .select({ id: hotelRoomBlocks._id, roomId: hotelRoomBlocks.roomId })
    .from(hotelRoomBlocks)
    .where(and(eq(hotelRoomBlocks.status, "active"), lte(hotelRoomBlocks.untilDay, today)));
  const now = new Date();
  for (const row of passed) await executor.update(hotelRoomBlocks).set({ status: "ended", endedAt: now, updatedAt: now }).where(eq(hotelRoomBlocks._id, row.id));
  // Rooms put out by hand before this lane (no window row) whose day back has come follow too.
  const stale = await executor.select({ id: hotelRooms._id }).from(hotelRooms).where(and(eq(hotelRooms.outOfOrder, true), lte(hotelRooms.outOfOrderUntil, today)));
  const rooms = [...new Set([...passed.map((row) => String(row.roomId)), ...stale.map((row) => String(row.id))])];
  for (const roomId of rooms) await syncRoomWindowInTx(executor, roomId, null);
  return rooms;
}
