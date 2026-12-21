import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelRoomNights, hotelRooms } from "@/lib/pg/schema";
import { BUSINESS_STATUSES, HOTEL_OPS_DAILY, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { businessDay } from "../../dates/business-time";
import { addDays, hotelOn } from "../hotel-access";
import { releaseExpiredHolds } from "../reservations/availability";
import { endPassedWindows } from "../rooms/room-out-of-order";
import { staysOver } from "./housekeeping-rules";
import { hotelOpsSettings } from "./ops-access";
import { ensureHousekeepingTask } from "./turnover";
// The maintenance listener rides with the worker: a downtime ended by a job still sets the room back.
import "../rooms/room-downtime";

/**
 * BT Wave 2 Lane H3 (D-785): a hotel's daily housekeeping, registered by `registerCoreJobs` (core/cron/jobs.ts).
 *
 *   hotel-ops.daily   hourly fan-out to every business that runs, run at the shop's 7 in the morning (`localHour`), inside the
 *                     business's scope (runTenant), only while the type's feature `hotel.pms` is the shop's:
 *                     - a `stay_over` cleaning task for each room staying over tonight (housekeeping-rules.ts `staysOver`),
 *                       unless the room has a task still to finish (the live index: a second run makes none);
 *                     - rooms whose out-of-order window's day back has come set back in service;
 *                     - holds past their time freed (`releaseExpiredHolds`, H1's).
 */

/** The day's stay-over tasks; answers how many were made. */
export async function makeStayOverTasks(today: string): Promise<number> {
  if (!(await hotelOpsSettings()).stayOverCleaning) return 0;
  const yesterday = addDays(today, -1);
  const rooms = await db.select({ _id: hotelRooms._id, locationId: hotelRooms.locationId, occupancy: hotelRooms.occupancy }).from(hotelRooms).where(eq(hotelRooms.status, "active"));
  if (!rooms.length) return 0;
  const nights = await db
    .select({ roomId: hotelRoomNights.roomId, night: hotelRoomNights.night, reservationId: hotelRoomNights.reservationId })
    .from(hotelRoomNights)
    .where(and(eq(hotelRoomNights.status, "active"), inArray(hotelRoomNights.night, [yesterday, today])));
  const booked = new Map<string, string>();
  for (const night of nights) booked.set(`${String(night.roomId)}:${night.night}`, String(night.reservationId));
  let made = 0;
  for (const room of rooms) {
    const tonight = booked.get(`${room._id}:${today}`) ?? null;
    const lastNight = booked.get(`${room._id}:${yesterday}`) ?? null;
    if (!staysOver(room, lastNight, tonight)) continue;
    if (await ensureHousekeepingTask(db, { roomId: room._id, locationId: room.locationId, kind: "stay_over", day: today, reservationId: tonight })) made += 1;
  }
  return made;
}

export async function runHotelOpsDaily(today: string, now: Date = new Date()): Promise<{ stayOver: number; roomsBack: number; holdsFreed: number }> {
  const stayOver = await makeStayOverTasks(today);
  const roomsBack = (await endPassedWindows(today)).length;
  const holdsFreed = await releaseExpiredHolds(now);
  return { stayOver, roomsBack, holdsFreed };
}

export function registerHotelOpsJobs(): void {
  registerJobHandler(HOTEL_OPS_DAILY, HOTEL_OPS_DAILY.schema, async ({ at, timezone }) => {
    if (!(await hotelOn())) return;
    await runHotelOpsDaily(businessDay(new Date(at), timezone), new Date(at));
  });
  registerTenantFanOut({ key: "hotel-ops-daily", job: HOTEL_OPS_DAILY, cron: "25 * * * *", slotSeconds: 3600, localHour: 7, statuses: BUSINESS_STATUSES });
}

registerHotelOpsJobs();
