import { and, asc, eq, gte, inArray, lt, notInArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelHousekeepingEvents, hotelHousekeepingTasks, hotelReservations, hotelRoomBlocks, hotelRoomNights, hotelRooms, locations, users as staff } from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError } from "../../api/errors";
import { businessDay, resolveTimeZone } from "../../dates/business-time";
import { getSettingsLean } from "../../settings/settings-store";
import { averageMinutes, minutesBetween } from "../housekeeping/housekeeping-rules";
import { HOTEL_OPS_KEYS, requireOps, type HotelOpsActor } from "../housekeeping/ops-access";
import { daysBetween, failIf, idOrNotFound, isDay, problemsBag, shopToday } from "../hotel-access";
import { nightsOf, pmsFigures, sumCounts, windowNights, type PmsCounts, type PmsFigures } from "./pms-rules";

/**
 * BT Wave 2 Lane H3 (D-785): the PMS reports, from the room-nights, the reservations and housekeeping (`hotel.reports`), per
 * branch and period (`fromDay` up to, not including, `toDay`; at most 366 nights), in the branches the member may see:
 *
 * - occupancy, ADR and RevPAR (pms-rules.ts): a night counts by its active `hotel_room_nights` row whatever the booking's
 *   status (Lane H2's in_house and checked_out count like confirmed; released rows never count); a room out of order on a
 *   night (its windows in `hotel_room_blocks`, active or ended, and the room's own current window) is out of the available
 *   count; per branch, the whole, and night by night;
 * - arrivals and departures (bookings arriving or leaving in the period, not cancelled and not no-show), no-shows (arriving in
 *   the period), cancellations (cancelled in the period, the shop's calendar), each with the bookings listed (at most 200);
 * - housekeeping times: tasks finished in the period, the minutes from start to done and from done to inspection, reopened
 *   tasks, per housekeeper;
 * - rooms out of order: each room's nights out in the period and why.
 */

export interface PmsQuery {
  locationId?: string | null;
  fromDay: string;
  toDay: string;
}

export interface BranchFigures extends PmsFigures {
  locationId: string;
  locationName: string | null;
  rooms: number;
}

export interface NightFigures extends PmsFigures {
  night: string;
  arrivals: number;
  departures: number;
}

export interface BookingLine {
  id: string;
  number: string;
  locationId: string;
  bookerName: string;
  arrival: string;
  departure: string;
  status: string;
  roomTotal: number;
}

export interface PmsReport {
  fromDay: string;
  toDay: string;
  nights: number;
  branches: BranchFigures[];
  whole: PmsFigures & { rooms: number };
  byNight: NightFigures[];
  movement: { arrivals: number; departures: number; noShows: number; cancellations: number; noShowList: BookingLine[]; cancellationList: BookingLine[] };
  housekeeping: {
    tasksDone: number;
    inspected: number;
    reopened: number;
    averageCleaningMinutes: number | null;
    averageInspectionWaitMinutes: number | null;
    byStaff: Array<{ staffId: string; name: string; tasksDone: number; averageCleaningMinutes: number | null }>;
  };
  outOfOrder: Array<{ roomId: string; number: string; locationId: string; nights: number; reasons: string[] }>;
}

export function pmsQueryProblems(query: PmsQuery): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!isDay(query.fromDay)) add("fromDay", "A day as YYYY-MM-DD");
  if (!isDay(query.toDay)) add("toDay", "A day as YYYY-MM-DD");
  if (isDay(query.fromDay) && isDay(query.toDay)) {
    if (query.toDay <= query.fromDay) add("toDay", "After the first day");
    else if (daysBetween(query.fromDay, query.toDay) > 366) add("toDay", "At most 366 nights");
  }
  return problems;
}

const NOT_STAYING = ["cancelled", "no_show"] as const;

export async function pmsReport(query: PmsQuery, viewer: HotelOpsActor): Promise<PmsReport> {
  requireOps(viewer, HOTEL_OPS_KEYS.reports);
  failIf(pmsQueryProblems(query));
  const { fromDay, toDay } = query;
  const periodNights = nightsOf(fromDay, toDay);
  const wanted = query.locationId ? idOrNotFound(query.locationId, "Branch not found") : null;
  if (wanted && !canAccessLocation(viewer.scope, wanted)) throw new NotFoundError("Branch not found");
  const inBranches = (column: AnyColumn): SQL | undefined => {
    if (wanted) return eq(column, wanted);
    if (viewer.scope.locationIds !== null) return inArray(column, viewer.scope.locationIds.length ? [...viewer.scope.locationIds] : ["000000000000000000000000"]);
    return undefined;
  };

  // Rooms: the active rooms, and any room with a night sold in the period.
  const [sold, activeRooms] = await Promise.all([
    db
      .select({ roomId: hotelRoomNights.roomId, locationId: hotelRoomNights.locationId, night: hotelRoomNights.night, amount: hotelRoomNights.amount, reservationId: hotelRoomNights.reservationId })
      .from(hotelRoomNights)
      .where(and(eq(hotelRoomNights.status, "active"), gte(hotelRoomNights.night, fromDay), lt(hotelRoomNights.night, toDay), inBranches(hotelRoomNights.locationId))),
    db
      .select({ room: hotelRooms, locationName: locations.name })
      .from(hotelRooms)
      .leftJoin(locations, eq(locations._id, hotelRooms.locationId))
      .where(and(eq(hotelRooms.status, "active"), inBranches(hotelRooms.locationId)))
      .orderBy(asc(hotelRooms.locationId), asc(hotelRooms.number)),
  ]);
  const roomById = new Map(activeRooms.map((row) => [row.room._id, row]));
  const soldRoomIds = [...new Set(sold.map((row) => String(row.roomId)))].filter((id) => !roomById.has(id));
  if (soldRoomIds.length) {
    const more = await db.select({ room: hotelRooms, locationName: locations.name }).from(hotelRooms).leftJoin(locations, eq(locations._id, hotelRooms.locationId)).where(inArray(hotelRooms._id, soldRoomIds));
    for (const row of more) roomById.set(row.room._id, row);
  }
  const rooms = [...roomById.values()].filter((row) => canAccessLocation(viewer.scope, row.room.locationId));
  const roomIds = rooms.map((row) => row.room._id);

  // Out-of-order nights per room: its windows (active or ended, cut at the day they ended) and its own current window.
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const blocks = roomIds.length
    ? await db
        .select({ roomId: hotelRoomBlocks.roomId, fromDay: hotelRoomBlocks.fromDay, untilDay: hotelRoomBlocks.untilDay, reason: hotelRoomBlocks.reason, status: hotelRoomBlocks.status, createdDay: sql<string>`((${hotelRoomBlocks.createdAt} at time zone ${timeZone})::date)::text`, endedDay: sql<string | null>`((${hotelRoomBlocks.endedAt} at time zone ${timeZone})::date)::text` })
        .from(hotelRoomBlocks)
        .where(and(inArray(hotelRoomBlocks.roomId, roomIds), inArray(hotelRoomBlocks.status, ["active", "ended"])))
    : [];
  const soldKey = new Set(sold.map((row) => `${String(row.roomId)}:${row.night}`));
  // Hotel port T6 (B19): a room counts from the night of the day it was made (the shop's calendar), not every night of the
  // period: three rooms made on the 9th are no rooms on the 1st to the 8th. A night sold before that day still counts.
  const firstNight = new Map(rooms.map(({ room }) => [room._id, businessDay(room.createdAt, timeZone)]));
  const hasNight = (roomId: string, night: string) => night >= (firstNight.get(roomId) ?? "") || soldKey.has(`${roomId}:${night}`);
  const outByRoom = new Map<string, { nights: Set<string>; reasons: Set<string> }>();
  for (const { room } of rooms) {
    const windows: Array<{ fromDay: string | null; untilDay: string | null }> = [];
    const reasons = new Set<string>();
    for (const block of blocks.filter((entry) => String(entry.roomId) === room._id)) {
      const start = block.fromDay ?? block.createdDay;
      let until = block.untilDay;
      if (block.status === "ended" && block.endedDay) until = until === null || block.endedDay < until ? block.endedDay : until;
      windows.push({ fromDay: start, untilDay: until });
      if (block.reason) reasons.add(block.reason);
    }
    if (room.outOfOrder) {
      windows.push({ fromDay: room.outOfOrderFrom ?? null, untilDay: room.outOfOrderUntil ?? null });
      if (room.outOfOrderReason) reasons.add(room.outOfOrderReason);
    }
    const nights = new Set([...windowNights(windows, fromDay, toDay)].filter((night) => !soldKey.has(`${room._id}:${night}`) && hasNight(room._id, night)));
    if (nights.size) outByRoom.set(room._id, { nights, reasons });
  }

  // Per branch.
  const branchIds = [...new Set(rooms.map((row) => row.room.locationId))];
  const branches: BranchFigures[] = branchIds.map((locationId) => {
    const own = rooms.filter((row) => row.room.locationId === locationId);
    const ownSold = sold.filter((row) => String(row.locationId) === locationId);
    const counts: PmsCounts = {
      roomNights: own.reduce((sum, row) => sum + periodNights.filter((night) => hasNight(row.room._id, night)).length, 0),
      outOfOrderNights: own.reduce((sum, row) => sum + (outByRoom.get(row.room._id)?.nights.size ?? 0), 0),
      soldNights: ownSold.length,
      revenue: ownSold.reduce((sum, row) => sum + Number(row.amount), 0),
    };
    return { locationId, locationName: own[0]?.locationName ?? null, rooms: own.length, ...pmsFigures(counts) };
  });
  const whole = { rooms: rooms.length, ...pmsFigures(sumCounts(branches)) };

  // Movement.
  const reservationScope = inBranches(hotelReservations.locationId);
  const [arriving, leaving, noShows, cancellations] = await Promise.all([
    db.select({ arrival: hotelReservations.arrival }).from(hotelReservations).where(and(gte(hotelReservations.arrival, fromDay), lt(hotelReservations.arrival, toDay), notInArray(hotelReservations.status, [...NOT_STAYING]), reservationScope)),
    db.select({ departure: hotelReservations.departure }).from(hotelReservations).where(and(gte(hotelReservations.departure, fromDay), lt(hotelReservations.departure, toDay), notInArray(hotelReservations.status, [...NOT_STAYING]), reservationScope)),
    bookingLines(and(eq(hotelReservations.status, "no_show"), gte(hotelReservations.arrival, fromDay), lt(hotelReservations.arrival, toDay), reservationScope)),
    bookingLines(and(eq(hotelReservations.status, "cancelled"), sql`(${hotelReservations.cancelledAt} at time zone ${timeZone})::date >= ${fromDay}::date`, sql`(${hotelReservations.cancelledAt} at time zone ${timeZone})::date < ${toDay}::date`, reservationScope)),
  ]);
  const arrivalsOn = countBy(arriving.map((row) => row.arrival));
  const departuresOn = countBy(leaving.map((row) => row.departure));

  const byNight: NightFigures[] = periodNights.map((night) => {
    const soldTonight = sold.filter((row) => row.night === night);
    const counts: PmsCounts = {
      roomNights: rooms.filter((row) => hasNight(row.room._id, night)).length,
      outOfOrderNights: rooms.filter((row) => outByRoom.get(row.room._id)?.nights.has(night)).length,
      soldNights: soldTonight.length,
      revenue: soldTonight.reduce((sum, row) => sum + Number(row.amount), 0),
    };
    return { night, arrivals: arrivalsOn.get(night) ?? 0, departures: departuresOn.get(night) ?? 0, ...pmsFigures(counts) };
  });

  // Housekeeping: tasks finished in the period (the shop's calendar).
  const tasks = await db
    .select({ task: hotelHousekeepingTasks, doneName: staff.name })
    .from(hotelHousekeepingTasks)
    .leftJoin(staff, eq(staff.id, hotelHousekeepingTasks.doneBy))
    .where(
      and(
        inArray(hotelHousekeepingTasks.status, ["done", "inspected"]),
        sql`(${hotelHousekeepingTasks.doneAt} at time zone ${timeZone})::date >= ${fromDay}::date`,
        sql`(${hotelHousekeepingTasks.doneAt} at time zone ${timeZone})::date < ${toDay}::date`,
        inBranches(hotelHousekeepingTasks.locationId),
      ),
    );
  const reopened = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(hotelHousekeepingEvents)
    .innerJoin(hotelHousekeepingTasks, eq(hotelHousekeepingTasks._id, hotelHousekeepingEvents.taskId))
    .where(
      and(
        eq(hotelHousekeepingEvents.kind, "reopened"),
        sql`(${hotelHousekeepingEvents.createdAt} at time zone ${timeZone})::date >= ${fromDay}::date`,
        sql`(${hotelHousekeepingEvents.createdAt} at time zone ${timeZone})::date < ${toDay}::date`,
        inBranches(hotelHousekeepingTasks.locationId),
      ),
    );
  const cleaning = tasks.map((row) => minutesBetween(row.task.startedAt, row.task.doneAt));
  const waiting = tasks.filter((row) => row.task.inspectedAt).map((row) => minutesBetween(row.task.doneAt, row.task.inspectedAt));
  const staffRows = new Map<string, { name: string; minutes: Array<number | null> }>();
  for (const row of tasks) {
    if (!row.task.doneBy) continue;
    const id = String(row.task.doneBy);
    const entry = staffRows.get(id) ?? { name: row.doneName ?? "", minutes: [] };
    entry.minutes.push(minutesBetween(row.task.startedAt, row.task.doneAt));
    staffRows.set(id, entry);
  }

  return {
    fromDay,
    toDay,
    nights: periodNights.length,
    branches,
    whole,
    byNight,
    movement: { arrivals: arriving.length, departures: leaving.length, noShows: noShows.length, cancellations: cancellations.length, noShowList: noShows.slice(0, 200), cancellationList: cancellations.slice(0, 200) },
    housekeeping: {
      tasksDone: tasks.length,
      inspected: tasks.filter((row) => row.task.status === "inspected").length,
      reopened: Number(reopened[0]?.count ?? 0),
      averageCleaningMinutes: averageMinutes(cleaning),
      averageInspectionWaitMinutes: averageMinutes(waiting),
      byStaff: [...staffRows.entries()].map(([staffId, entry]) => ({ staffId, name: entry.name, tasksDone: entry.minutes.length, averageCleaningMinutes: averageMinutes(entry.minutes) })).sort((a, b) => b.tasksDone - a.tasksDone),
    },
    outOfOrder: rooms
      .filter((row) => outByRoom.has(row.room._id))
      .map((row) => ({ roomId: row.room._id, number: row.room.number, locationId: row.room.locationId, nights: outByRoom.get(row.room._id)!.nights.size, reasons: [...outByRoom.get(row.room._id)!.reasons] })),
  };
}

function countBy(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

async function bookingLines(where: SQL | undefined): Promise<BookingLine[]> {
  const rows = await db
    .select({ id: hotelReservations._id, number: hotelReservations.number, locationId: hotelReservations.locationId, bookerName: hotelReservations.bookerName, arrival: hotelReservations.arrival, departure: hotelReservations.departure, status: hotelReservations.status, roomTotal: hotelReservations.roomTotal })
    .from(hotelReservations)
    .where(where)
    .orderBy(asc(hotelReservations.arrival), asc(hotelReservations.number))
    .limit(500);
  return rows.map((row) => ({ id: String(row.id), number: row.number, locationId: String(row.locationId), bookerName: row.bookerName, arrival: row.arrival, departure: row.departure, status: row.status, roomTotal: Number(row.roomTotal) }));
}

/** The report for the month so far (the screen's first read). */
export async function pmsReportThisMonth(viewer: HotelOpsActor, locationId?: string | null): Promise<PmsReport> {
  const today = await shopToday();
  const first = `${today.slice(0, 7)}-01`;
  const tomorrow = new Date(`${today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return pmsReport({ locationId: locationId ?? null, fromDay: first, toDay: tomorrow.toISOString().slice(0, 10) }, viewer);
}
