import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelChannelMappings, hotelChannelPushes, hotelChannels, hotelRatePlans, hotelRoomNights, hotelRooms, hotelRoomTypes, type HotelChannelRow } from "@/lib/pg/schema";
import { requireTenantId } from "@/lib/port-shims/tenancy";
import type { Executor } from "@/lib/pg/transaction";
import { enqueueInTx, HOTEL_CHANNELS_PUSH } from "@/lib/port-shims/jobs";
import { addDays, shopToday } from "../hotel-access";
import { readHotelSettings } from "../hotel-settings";
import { datedPriceOf, datedPricesOf, pricingPlanOf } from "../rates/rate-plans";
import { priceNight } from "../rates/rate-rules";
import { takenNightsIn } from "../reservations/availability";
import { branchRooms } from "../rooms/rooms";
import { onHotelInventoryChange, type HotelInventoryChange } from "./channel-hooks";
import { openChannel } from "./channel-open";
import { batchesOf, freeRoomsOn, pushKeysFor } from "./channel-rules";
import { channelAdapter } from "./providers/registry";
import type { PushNight } from "./providers/types";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): availability, rates and restrictions pushed to the channel managers after commit.
 *
 * - **Marked in the writer's transaction.** Every change that moves them tells `hotelInventoryChanged` (H1's reservation events,
 *   H3's out-of-order windows, H1's rate plans; ./channel-hooks.ts); this file's listener upserts one `hotel_channel_pushes`
 *   row per (channel, room type, night) for every connection that is on and maps the type (`dirty_at` now: coalesced, however
 *   many changes touched it) and enqueues `hotel-channels.push` in the same transaction (once per business at a time: the
 *   singleton key). A rolled-back booking marks nothing and queues nothing.
 * - **Pushed after commit.** The job reads each connection's dirty rows (never pushed, or changed since), works out each night
 *   of a room type (free rooms of the branch, the mapped plans' price and minimum stay, closed when nothing is free) and hands
 *   one batch per room type to the adapter. Sent rows are marked pushed (only if not marked again meanwhile); a failure keeps
 *   them dirty with the error and the attempt count, and `hotel-channels.sweep` sends them again (the recovery).
 */

const PUSH_LIMIT = 2000;
/** How far ahead a room or a rate change is told to the channels. */
export const HORIZON_DAYS = 365;

/** Upserts the dirty rows and queues the push, inside the caller's transaction. Answers how many rows it marked. */
async function markKeysIn(executor: Executor, keys: ReadonlyArray<{ channelId: string; roomTypeId: string; night: string }>): Promise<number> {
  if (!keys.length) return 0;
  const now = new Date();
  for (let index = 0; index < keys.length; index += 500) {
    const chunk = keys.slice(index, index + 500);
    await executor
      .insert(hotelChannelPushes)
      .values(chunk.map((key) => ({ channelId: key.channelId, roomTypeId: key.roomTypeId, night: key.night, dirtyAt: now })))
      .onConflictDoUpdate({ target: [hotelChannelPushes.channelId, hotelChannelPushes.roomTypeId, hotelChannelPushes.night], set: { dirtyAt: now } });
  }
  await enqueueInTx(executor, HOTEL_CHANNELS_PUSH, { v: 1 }, { singletonKey: `hotel-channels-push:${requireTenantId()}`, singletonSeconds: 5, startAfter: 2 });
  return keys.length;
}

/** The connections that are on and map these room types (all connections' mappings when `channelIds` names them). */
async function mappedTypes(executor: Executor, roomTypeIds: readonly string[], channelIds?: readonly string[]) {
  if (!roomTypeIds.length) return [];
  return executor
    .select({ channelId: hotelChannelMappings.channelId, roomTypeId: hotelChannelMappings.roomTypeId })
    .from(hotelChannelMappings)
    .innerJoin(hotelChannels, eq(hotelChannels._id, hotelChannelMappings.channelId))
    .where(
      and(
        eq(hotelChannelMappings.kind, "room_type"),
        eq(hotelChannelMappings.status, "active"),
        inArray(hotelChannelMappings.roomTypeId, [...roomTypeIds]),
        channelIds ? inArray(hotelChannels._id, [...channelIds]) : eq(hotelChannels.enabled, true),
      ),
    );
}

/** Room types over nights (from `fromNight`, before `toNight`), marked for the push. */
export async function markRoomTypesDirtyIn(executor: Executor, change: { roomTypeIds: readonly string[]; fromNight: string; toNight: string; channelIds?: readonly string[] }): Promise<number> {
  const mapped = await mappedTypes(executor, change.roomTypeIds, change.channelIds);
  if (!mapped.length) return 0;
  const changes: Array<{ roomTypeId: string; night: string }> = [];
  for (const roomTypeId of new Set(change.roomTypeIds)) for (let night = change.fromNight; night < change.toNight; night = addDays(night, 1)) changes.push({ roomTypeId, night });
  return markKeysIn(executor, pushKeysFor(changes, mapped, await shopToday()));
}

/** The listener every hotel writer tells (./channel-hooks.ts). */
export async function onInventoryChange(executor: Executor, change: HotelInventoryChange): Promise<void> {
  if ("reservationId" in change) {
    // Every night the booking ever held (taken or released): the old nights free up, the new ones fill.
    const nights = await executor.selectDistinct({ roomTypeId: hotelRoomNights.roomTypeId, night: hotelRoomNights.night }).from(hotelRoomNights).where(eq(hotelRoomNights.reservationId, change.reservationId));
    if (!nights.length) return;
    const mapped = await mappedTypes(executor, [...new Set(nights.map((row) => row.roomTypeId))]);
    if (!mapped.length) return;
    await markKeysIn(executor, pushKeysFor(nights, mapped, await shopToday()));
    return;
  }
  const today = await shopToday();
  if ("roomId" in change) {
    const [room] = await executor.select({ roomTypeId: hotelRooms.roomTypeId }).from(hotelRooms).where(eq(hotelRooms._id, change.roomId)).limit(1);
    if (room) await markRoomTypesDirtyIn(executor, { roomTypeIds: [room.roomTypeId], fromNight: today, toNight: addDays(today, HORIZON_DAYS) });
    return;
  }
  await markRoomTypesDirtyIn(executor, { roomTypeIds: change.roomTypeIds, fromNight: change.fromNight ?? today, toNight: change.toNight ?? addDays(today, HORIZON_DAYS) });
}

onHotelInventoryChange("hotel-channels", onInventoryChange);

interface DirtyRow {
  id: string;
  channelId: string;
  roomTypeId: string;
  night: string;
  dirtyAt: Date;
}

/** One connection's nights of one room type, as the channel is told them. */
async function nightsFor(channel: HotelChannelRow, roomTypeId: string, nights: readonly string[], weekendNights: readonly number[], now: Date): Promise<PushNight[]> {
  const first = nights[0]!;
  const end = addDays(nights[nights.length - 1]!, 1);
  const rooms = (await branchRooms(db, channel.locationId)).filter((entry) => entry.room.roomTypeId === roomTypeId);
  const read = await takenNightsIn(db, channel.locationId, first, end, { skipExpiredHolds: true, now });
  const planMappings = await db
    .select({ code: hotelChannelMappings.channelCode, plan: hotelRatePlans })
    .from(hotelChannelMappings)
    .innerJoin(hotelRatePlans, eq(hotelRatePlans._id, hotelChannelMappings.ratePlanId))
    .where(and(eq(hotelChannelMappings.channelId, channel._id), eq(hotelChannelMappings.kind, "rate_plan"), eq(hotelChannelMappings.status, "active"), eq(hotelChannelMappings.roomTypeId, roomTypeId)));
  const [type] = await db.select().from(hotelRoomTypes).where(eq(hotelRoomTypes._id, roomTypeId)).limit(1);
  const prices = await datedPricesOf(planMappings.map((row) => row.plan._id));
  const people = { adults: type?.baseAdults ?? 1, children: 0, extraBeds: 0, baseAdults: type?.baseAdults ?? 1, baseChildren: type?.baseChildren ?? 0 };
  const typeRooms = rooms.map((entry) => ({ id: entry.room._id, outOfOrder: entry.room.outOfOrder, outOfOrderFrom: entry.room.outOfOrderFrom ?? null, outOfOrderUntil: entry.room.outOfOrderUntil ?? null }));
  return nights.map((night) => {
    const available = type?.status === "active" ? freeRoomsOn(typeRooms, read.taken, night) : 0;
    const rates = planMappings
      .filter((row) => row.plan.status === "active" && (!row.plan.validFrom || night >= row.plan.validFrom) && (!row.plan.validTo || night <= row.plan.validTo))
      .map((row) => ({ rateCode: row.code, price: priceNight(pricingPlanOf(row.plan), (prices.get(row.plan._id) ?? []).map(datedPriceOf), night, weekendNights, people).rate, minStay: row.plan.minNights }));
    return { night, available, rates, closed: available === 0 };
  });
}

/** Sends every connection's dirty rows (or one connection's). Answers how many rows were sent and how many failed. */
export async function pushDirtyNights(options: { channelId?: string; now?: Date } = {}): Promise<{ sent: number; failed: number }> {
  const now = options.now ?? new Date();
  const channels = await db.select().from(hotelChannels).where(and(eq(hotelChannels.enabled, true), options.channelId ? eq(hotelChannels._id, options.channelId) : undefined));
  if (!channels.length) return { sent: 0, failed: 0 };
  const settings = await readHotelSettings();
  const today = await shopToday(now);
  let sent = 0;
  let failed = 0;
  for (const channel of channels) {
    const adapter = channelAdapter(channel.provider);
    if (!adapter) continue;
    const rows: DirtyRow[] = await db
      .select({ id: hotelChannelPushes._id, channelId: hotelChannelPushes.channelId, roomTypeId: hotelChannelPushes.roomTypeId, night: hotelChannelPushes.night, dirtyAt: hotelChannelPushes.dirtyAt })
      .from(hotelChannelPushes)
      .where(and(eq(hotelChannelPushes.channelId, channel._id), or(isNull(hotelChannelPushes.pushedAt), gt(hotelChannelPushes.dirtyAt, hotelChannelPushes.pushedAt))))
      .orderBy(asc(hotelChannelPushes.night))
      .limit(PUSH_LIMIT);
    const live = rows.filter((row) => row.night >= today);
    const past = rows.filter((row) => row.night < today);
    // A past night is not sold any more: marked done without a call.
    if (past.length) await db.update(hotelChannelPushes).set({ pushedAt: now }).where(inArray(hotelChannelPushes._id, past.map((row) => row.id)));
    if (!live.length) continue;
    const provider = await openChannel(channel);
    if (!provider) continue;
    const codes = await db
      .select({ roomTypeId: hotelChannelMappings.roomTypeId, code: hotelChannelMappings.channelCode })
      .from(hotelChannelMappings)
      .where(and(eq(hotelChannelMappings.channelId, channel._id), eq(hotelChannelMappings.kind, "room_type"), eq(hotelChannelMappings.status, "active")));
    let lastError: string | null = null;
    for (const batch of batchesOf(live)) {
      const code = codes.find((row) => row.roomTypeId === batch.roomTypeId)?.code;
      const ids = batch.rows.map((row) => row.id);
      if (!code) {
        // Unmapped since: nothing to tell the channel.
        await db.update(hotelChannelPushes).set({ pushedAt: now }).where(inArray(hotelChannelPushes._id, ids));
        continue;
      }
      let result: Awaited<ReturnType<typeof provider.push>>;
      try {
        const nights = await nightsFor(channel, batch.roomTypeId, batch.rows.map((row) => row.night), settings.weekendNights, now);
        result = await provider.push({ propertyId: channel.propertyId, roomCode: code, nights });
      } catch (error) {
        result = { ok: false, retryable: true, error: error instanceof Error ? error.message : String(error) };
      }
      if (result.ok) {
        // Only rows not marked again since this push read them.
        await db.update(hotelChannelPushes).set({ pushedAt: now, attempts: 0, lastError: null }).where(and(inArray(hotelChannelPushes._id, ids), lte(hotelChannelPushes.dirtyAt, now)));
        sent += ids.length;
      } else {
        lastError = result.error.slice(0, 500);
        await db.update(hotelChannelPushes).set({ attempts: sql`least(${hotelChannelPushes.attempts} + 1, 32000)`, lastError }).where(inArray(hotelChannelPushes._id, ids));
        failed += ids.length;
      }
    }
    await db.update(hotelChannels).set({ lastPushAt: now, lastPushError: lastError }).where(eq(hotelChannels._id, channel._id));
  }
  return { sent, failed };
}

/** How many nights wait to be sent, and the last error, per connection (the settings page). */
export async function pushBacklog(channelId: string): Promise<{ waiting: number; failing: number; lastError: string | null }> {
  const [row] = await db
    .select({
      waiting: sql<number>`count(*)::int`,
      failing: sql<number>`count(*) filter (where ${hotelChannelPushes.attempts} > 0)::int`,
      lastError: sql<string | null>`max(${hotelChannelPushes.lastError})`,
    })
    .from(hotelChannelPushes)
    .where(and(eq(hotelChannelPushes.channelId, channelId), or(isNull(hotelChannelPushes.pushedAt), gt(hotelChannelPushes.dirtyAt, hotelChannelPushes.pushedAt))));
  return { waiting: Number(row?.waiting ?? 0), failing: Number(row?.failing ?? 0), lastError: row?.lastError ?? null };
}
