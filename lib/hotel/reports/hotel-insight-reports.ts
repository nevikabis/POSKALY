import * as z from "zod";
import { and, asc, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  hotelAgents,
  hotelDeposits,
  hotelGuests,
  hotelMinibarCounts,
  hotelMoneyEvents,
  hotelRatePlans,
  hotelReservationGuests,
  hotelReservationRooms,
  hotelReservations,
  hotelRoomNights,
  hotelRooms,
  hotelRoomTypes,
} from "@/lib/pg/schema";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { branchCondition, periodInstants, type ReportClock, type ReportViewer } from "../../reports/report-context";
import { defineReport, NoParams, resultFrame } from "../../reports/report-module";
import { daysInPeriod } from "../../reports/report-period";
import type { ReportInput } from "../../reports/report-query";
import type { ReportColumn, ReportRow } from "../../reports/report-types";
import { shopCountry } from "../guests/guests";
import { round4 } from "./folio-reconciliation-rules";
import { flashRows, isForeignGuest, minibarByItem, mixRows, monthStartOf, type FlashMoney, type MixInput } from "./hotel-insight-rules";
import { pmsReport } from "./pms-reports";

/**
 * D-847 (a hotel's Reports tab, owner's request after the analysis of `/seaview-hotel/reports`): the hotel's reports a
 * manager asks for that the Hotel group lacked, each in the report catalog (group `hotel`, key `hotel.reports`, plan feature
 * `hotel.pms`), read, exported and scheduled as every report is:
 *
 * - hotel-manager-flash         the manager's day report: rooms, occupancy, ADR, RevPAR, room revenue, arrivals, departures,
 *                               no-shows, cancellations and the front desk's money, for the period and the month to date, and
 *                               the guests in house now (pms-reports.ts' figures, the money events');
 * - hotel-forecast              the nights ahead from today (7 to 90): rooms booked, occupancy, revenue on the books, arrivals
 *                               and departures, night by night (the same PMS figures over a coming window);
 * - hotel-booking-sources       the period's room-nights by where the bookings came from (walk-in, phone, website, OTA…) or by
 *                               agent: bookings, nights, revenue, ADR, share, and the bookings cancelled or no-show;
 * - hotel-room-type-performance the period's room-nights by room type (with its rooms and occupancy), rate plan or meal plan;
 * - hotel-in-house-guests       now: every guest staying, with the room, the dates, nationality and document (the guest
 *                               register the police ask for); "From abroad" keeps the guests whose nationality is not the shop's;
 * - hotel-deposits-held         now: every advance still held, by booking: received, used, kept, refunded and what is left;
 * - hotel-minibar               the period's minibar counts by item: units taken, their amount, the rooms.
 *
 * A night counts by its active room-night row (as the occupancy report). The branch filter and the member's branches narrow
 * every figure (branchCondition; pmsReport its own way). Money is the business currency's.
 */

const asOps = (viewer: ReportViewer) => ({ userId: viewer.userId, name: viewer.name, permissions: viewer.permissions, scope: viewer.scope });

const addDays = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

function periodOf(input: ReportInput, clock: ReportClock): { from: string; to: string } {
  return input.period ? { from: input.period.from, to: input.period.to } : { from: clock.today, to: clock.today };
}

/** The PMS window of an inclusive period, cut to its last 366 nights. */
function windowOf(period: { from: string; to: string }): { fromDay: string; toDay: string } {
  const toDay = addDays(period.to, 1);
  const earliest = addDays(toDay, -366);
  return { fromDay: period.from < earliest ? earliest : period.from, toDay };
}

const money = (value: unknown) => round4(Number(value ?? 0));
const sumOf = (rows: readonly ReportRow[], key: string) => round4(rows.reduce((sum, row) => sum + Number(row.cells[key] ?? 0), 0));

// ------------------------------------------------------------------ the manager's day report

const FLASH_COLUMNS: ReportColumn[] = [
  { key: "hotelWindow", kind: "text" },
  { key: "soldNights", kind: "number" },
  { key: "availableNights", kind: "number" },
  { key: "occupancyPercent", kind: "percent" },
  { key: "adr", kind: "money" },
  { key: "revpar", kind: "money" },
  { key: "roomRevenue", kind: "money" },
  { key: "arrivals", kind: "number" },
  { key: "departures", kind: "number" },
  { key: "noShows", kind: "number" },
  { key: "cancellations", kind: "number" },
  { key: "netCollected", kind: "money" },
];

async function frontDeskMoney(input: ReportInput, viewer: ReportViewer, clock: ReportClock, period: { from: string; to: string }): Promise<FlashMoney> {
  const { start, end } = periodInstants(period, clock.timezone);
  const [row] = await db
    .select({
      collected: sql<string>`coalesce(sum(${hotelMoneyEvents.amount}) filter (where ${hotelMoneyEvents.kind} in ('deposit_charge', 'folio_payment')), 0)`,
      refunded: sql<string>`coalesce(sum(${hotelMoneyEvents.amount}) filter (where ${hotelMoneyEvents.kind} in ('deposit_refund', 'folio_refund')), 0)`,
    })
    .from(hotelMoneyEvents)
    .where(and(gte(hotelMoneyEvents.createdAt, start), lt(hotelMoneyEvents.createdAt, end), branchCondition(viewer.scope, input.locationId, hotelMoneyEvents.locationId)));
  return { collected: money(row?.collected), refunded: money(row?.refunded) };
}

export const hotelManagerFlashReport = defineReport({
  key: "hotel-manager-flash",
  params: NoParams,
  async run(input, viewer, clock) {
    const period = periodOf(input, clock);
    const month = { from: monthStartOf(period.to), to: period.to };
    const ops = asOps(viewer);
    const [periodReport, monthReport, periodMoney, monthMoney, inHouse] = await Promise.all([
      pmsReport({ locationId: input.locationId, ...windowOf(period) }, ops),
      pmsReport({ locationId: input.locationId, ...windowOf(month) }, ops),
      frontDeskMoney(input, viewer, clock, period),
      frontDeskMoney(input, viewer, clock, month),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(hotelReservations)
        .where(and(eq(hotelReservations.status, "in_house"), branchCondition(viewer.scope, input.locationId, hotelReservations.locationId))),
    ]);
    const staying = Number(inHouse[0]?.count ?? 0);
    const rows: ReportRow[] = flashRows(periodReport, monthReport, { period: periodMoney, month: monthMoney }).map((row) => ({
      cells: { hotelWindow: `reports.values.hotelWindow.${row.window}`, ...row.figures },
      translate: ["hotelWindow"],
    }));
    return {
      ...resultFrame("hotel-manager-flash", input, viewer, clock),
      columns: FLASH_COLUMNS,
      rows,
      totals: null,
      notes: [{ key: "reports.notes.hotelManagerFlash", values: { from: month.from } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.occupancyPercent", value: periodReport.whole.occupancyPercent, kind: "percent", strong: true },
        { label: "reports.columns.adr", value: periodReport.whole.adr, kind: "money" },
        { label: "reports.columns.revpar", value: periodReport.whole.revpar, kind: "money" },
        { label: "reports.columns.roomRevenue", value: periodReport.whole.revenue, kind: "money" },
        { label: "reports.columns.hotelInHouse", value: staying, kind: "number" },
      ],
    };
  },
});

// ------------------------------------------------------------------ the nights ahead

const FORECAST_COLUMNS: ReportColumn[] = [
  { key: "night", kind: "day" },
  { key: "availableNights", kind: "number" },
  { key: "soldNights", kind: "number" },
  { key: "hotelFreeRooms", kind: "number" },
  { key: "occupancyPercent", kind: "percent" },
  { key: "roomRevenue", kind: "money" },
  { key: "adr", kind: "money" },
  { key: "arrivals", kind: "number" },
  { key: "departures", kind: "number" },
];

export const hotelForecastReport = defineReport({
  key: "hotel-forecast",
  params: z.object({ horizon: z.enum(["7", "14", "30", "60", "90"]).catch("30") }),
  async run(input, viewer, clock) {
    const nights = Number(input.params.horizon ?? "30");
    const report = await pmsReport({ locationId: input.locationId, fromDay: clock.today, toDay: addDays(clock.today, nights) }, asOps(viewer));
    const rows: ReportRow[] = report.byNight.map((night) => ({
      cells: {
        night: night.night,
        availableNights: night.availableNights,
        soldNights: night.soldNights,
        hotelFreeRooms: Math.max(0, night.availableNights - night.soldNights),
        occupancyPercent: night.occupancyPercent,
        roomRevenue: night.revenue,
        adr: night.adr,
        arrivals: night.arrivals,
        departures: night.departures,
      },
      style: night.occupancyPercent >= 90 ? "warning" : undefined,
    }));
    const whole = report.whole;
    return {
      ...resultFrame("hotel-forecast", input, viewer, clock),
      columns: FORECAST_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: {
        availableNights: whole.availableNights,
        soldNights: whole.soldNights,
        hotelFreeRooms: Math.max(0, whole.availableNights - whole.soldNights),
        occupancyPercent: whole.occupancyPercent,
        roomRevenue: whole.revenue,
        adr: whole.adr,
        arrivals: report.movement.arrivals,
        departures: report.movement.departures,
      },
      notes: [{ key: "reports.notes.hotelForecast", values: { nights } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.occupancyPercent", value: whole.occupancyPercent, kind: "percent", strong: true },
        { label: "reports.columns.soldNights", value: whole.soldNights, kind: "number" },
        { label: "reports.columns.roomRevenue", value: whole.revenue, kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ business mix

const MIX_COLUMNS: ReportColumn[] = [
  { key: "hotelGroup", kind: "text" },
  { key: "hotelBookings", kind: "number" },
  { key: "nights", kind: "number" },
  { key: "roomRevenue", kind: "money" },
  { key: "adr", kind: "money" },
  { key: "hotelShare", kind: "percent" },
];

/** The period's active room-nights summed by a key (a SQL expression) and its label. */
async function nightsBy(input: ReportInput, viewer: ReportViewer, clock: ReportClock, key: ReturnType<typeof sql<string | null>>, label: ReturnType<typeof sql<string | null>>) {
  const period = periodOf(input, clock);
  return db
    .select({
      key: key,
      label: label,
      nights: sql<number>`count(*)::int`,
      revenue: sql<string>`coalesce(sum(${hotelRoomNights.amount}), 0)`,
      bookings: sql<number>`count(distinct ${hotelRoomNights.reservationId})::int`,
    })
    .from(hotelRoomNights)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelRoomNights.reservationId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .leftJoin(hotelAgents, eq(hotelAgents._id, hotelReservations.agentId))
    .leftJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelRoomNights.roomTypeId))
    .leftJoin(hotelRatePlans, eq(hotelRatePlans._id, hotelRoomNights.ratePlanId))
    .where(
      and(
        eq(hotelRoomNights.status, "active"),
        gte(hotelRoomNights.night, period.from),
        lte(hotelRoomNights.night, period.to),
        branchCondition(viewer.scope, input.locationId, hotelRoomNights.locationId),
      ),
    )
    .groupBy(key, label);
}

const SOURCE_COLUMNS: ReportColumn[] = [
  ...MIX_COLUMNS,
  { key: "cancellations", kind: "number" },
  { key: "noShows", kind: "number" },
];

export const hotelBookingSourcesReport = defineReport({
  key: "hotel-booking-sources",
  params: z.object({ groupBy: z.enum(["source", "agent"]).catch("source") }),
  async run(input, viewer, clock) {
    const byAgent = input.params.groupBy === "agent";
    const key = byAgent ? sql<string | null>`${hotelReservations.agentId}` : sql<string | null>`${hotelReservations.source}`;
    const label = byAgent ? sql<string | null>`${hotelAgents.name}` : sql<string | null>`${hotelReservations.source}`;
    const period = periodOf(input, clock);
    const [grouped, lost] = await Promise.all([
      nightsBy(input, viewer, clock, key, label),
      db
        .select({
          key: byAgent ? sql<string | null>`${hotelReservations.agentId}` : sql<string | null>`${hotelReservations.source}`,
          label: byAgent ? sql<string | null>`${hotelAgents.name}` : sql<string | null>`${hotelReservations.source}`,
          cancellations: sql<number>`count(*) filter (where ${hotelReservations.status} = 'cancelled')::int`,
          noShows: sql<number>`count(*) filter (where ${hotelReservations.status} = 'no_show')::int`,
        })
        .from(hotelReservations)
        .leftJoin(hotelAgents, eq(hotelAgents._id, hotelReservations.agentId))
        .where(
          and(
            inArray(hotelReservations.status, ["cancelled", "no_show"]),
            gte(hotelReservations.arrival, period.from),
            lte(hotelReservations.arrival, period.to),
            branchCondition(viewer.scope, input.locationId, hotelReservations.locationId),
          ),
        )
        .groupBy(byAgent ? sql`${hotelReservations.agentId}` : sql`${hotelReservations.source}`, byAgent ? sql`${hotelAgents.name}` : sql`${hotelReservations.source}`),
    ]);
    const lostByKey = new Map(lost.map((row) => [row.key ?? "", row]));
    const inputs: MixInput[] = grouped.map((row) => ({ key: row.key ?? "", label: row.label ?? "", nights: Number(row.nights), revenue: Number(row.revenue), bookings: Number(row.bookings) }));
    for (const row of lost) if (!inputs.some((entry) => entry.key === (row.key ?? ""))) inputs.push({ key: row.key ?? "", label: row.label ?? "", nights: 0, revenue: 0, bookings: 0 });
    const mixed = mixRows(inputs, daysInPeriod(period.from, period.to));
    const rows: ReportRow[] = mixed.map((row) => {
      const translated = !byAgent || !row.key;
      return {
        cells: {
          hotelGroup: byAgent ? (row.key ? row.label : "reports.values.hotelDirect") : `hotel.booking.sources.${row.key}`,
          hotelBookings: row.bookings,
          nights: row.nights,
          roomRevenue: row.revenue,
          adr: row.adr,
          hotelShare: row.share,
          cancellations: Number(lostByKey.get(row.key)?.cancellations ?? 0),
          noShows: Number(lostByKey.get(row.key)?.noShows ?? 0),
        },
        translate: translated ? ["hotelGroup"] : [],
      };
    });
    const nights = sumOf(rows, "nights");
    const revenue = sumOf(rows, "roomRevenue");
    return {
      ...resultFrame("hotel-booking-sources", input, viewer, clock),
      columns: SOURCE_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { hotelBookings: sumOf(rows, "hotelBookings"), nights, roomRevenue: revenue, adr: nights > 0 ? round4(revenue / nights) : 0, hotelShare: rows.length ? 100 : 0, cancellations: sumOf(rows, "cancellations"), noShows: sumOf(rows, "noShows") },
      notes: [{ key: "reports.notes.hotelBookingSources" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.roomRevenue", value: revenue, kind: "money", strong: true },
        { label: "reports.columns.nights", value: nights, kind: "number" },
        { label: "reports.columns.adr", value: nights > 0 ? round4(revenue / nights) : 0, kind: "money" },
      ],
    };
  },
});

const ROOM_TYPE_COLUMNS: ReportColumn[] = [
  { key: "hotelGroup", kind: "text" },
  { key: "hotelRooms", kind: "number" },
  { key: "hotelBookings", kind: "number" },
  { key: "nights", kind: "number" },
  { key: "occupancyPercent", kind: "percent" },
  { key: "roomRevenue", kind: "money" },
  { key: "adr", kind: "money" },
  { key: "hotelShare", kind: "percent" },
];

export const hotelRoomTypePerformanceReport = defineReport({
  key: "hotel-room-type-performance",
  params: z.object({ groupBy: z.enum(["roomType", "ratePlan", "mealPlan"]).catch("roomType") }),
  async run(input, viewer, clock) {
    const groupBy = input.params.groupBy ?? "roomType";
    const key =
      groupBy === "roomType" ? sql<string | null>`${hotelRoomNights.roomTypeId}` : groupBy === "ratePlan" ? sql<string | null>`${hotelRoomNights.ratePlanId}` : sql<string | null>`${hotelReservationRooms.mealPlan}`;
    const label =
      groupBy === "roomType"
        ? sql<string | null>`${hotelRoomTypes.name}`
        : groupBy === "ratePlan"
          ? sql<string | null>`case when ${hotelRatePlans.name} is null then null else ${hotelRatePlans.name} || ' · ' || coalesce(${hotelRoomTypes.name}, '') end`
          : sql<string | null>`${hotelReservationRooms.mealPlan}`;
    const period = periodOf(input, clock);
    const [grouped, roomCounts] = await Promise.all([
      nightsBy(input, viewer, clock, key, label),
      groupBy === "roomType"
        ? db
            .select({ roomTypeId: hotelRooms.roomTypeId, rooms: sql<number>`count(*)::int` })
            .from(hotelRooms)
            .where(and(eq(hotelRooms.status, "active"), branchCondition(viewer.scope, input.locationId, hotelRooms.locationId)))
            .groupBy(hotelRooms.roomTypeId)
        : Promise.resolve([] as Array<{ roomTypeId: string; rooms: number }>),
    ]);
    const roomsOf = new Map(roomCounts.map((row) => [String(row.roomTypeId), Number(row.rooms)]));
    const mixed = mixRows(
      grouped.map((row) => ({ key: row.key ?? "", label: row.label ?? "", nights: Number(row.nights), revenue: Number(row.revenue), bookings: Number(row.bookings), rooms: groupBy === "roomType" ? (roomsOf.get(row.key ?? "") ?? 0) : null })),
      daysInPeriod(period.from, period.to),
    );
    const rows: ReportRow[] = mixed.map((row) => ({
      cells: {
        hotelGroup: groupBy === "mealPlan" ? `hotel.booking.meals.${row.key}` : row.key ? row.label : "reports.values.hotelNoRatePlan",
        hotelRooms: row.rooms ?? null,
        hotelBookings: row.bookings,
        nights: row.nights,
        occupancyPercent: row.occupancyPercent,
        roomRevenue: row.revenue,
        adr: row.adr,
        hotelShare: row.share,
      },
      translate: groupBy === "mealPlan" || !row.key ? ["hotelGroup"] : [],
    }));
    const nights = sumOf(rows, "nights");
    const revenue = sumOf(rows, "roomRevenue");
    const columns = groupBy === "roomType" ? ROOM_TYPE_COLUMNS : ROOM_TYPE_COLUMNS.filter((column) => column.key !== "hotelRooms" && column.key !== "occupancyPercent");
    return {
      ...resultFrame("hotel-room-type-performance", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: { hotelBookings: sumOf(rows, "hotelBookings"), nights, roomRevenue: revenue, adr: nights > 0 ? round4(revenue / nights) : 0, hotelShare: rows.length ? 100 : 0 },
      notes: [{ key: "reports.notes.hotelRoomTypePerformance" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.roomRevenue", value: revenue, kind: "money", strong: true },
        { label: "reports.columns.nights", value: nights, kind: "number" },
        { label: "reports.columns.adr", value: nights > 0 ? round4(revenue / nights) : 0, kind: "money" },
      ],
    };
  },
});

// ------------------------------------------------------------------ guests in house

const IN_HOUSE_COLUMNS: ReportColumn[] = [
  { key: "hotelGuest", kind: "text" },
  { key: "room", kind: "text" },
  { key: "hotelBooking", kind: "text" },
  { key: "arrival", kind: "day" },
  { key: "departure", kind: "day" },
  { key: "hotelNationality", kind: "text" },
  { key: "hotelIdKind", kind: "text" },
  { key: "hotelIdNumber", kind: "text" },
  { key: "phone", kind: "text" },
];

export const hotelInHouseGuestsReport = defineReport({
  key: "hotel-in-house-guests",
  params: z.object({ guests: z.enum(["all", "foreign"]).catch("all") }),
  async run(input, viewer, clock) {
    const foreignOnly = input.params.guests === "foreign";
    const [staying, country] = await Promise.all([
      db
        .select({
          reservationId: hotelReservations._id,
          number: hotelReservations.number,
          arrival: hotelReservations.arrival,
          departure: hotelReservations.departure,
          reservationRoomId: hotelReservationGuests.reservationRoomId,
          fullName: hotelGuests.fullName,
          nationality: hotelGuests.nationality,
          idKind: hotelGuests.idKind,
          idNumber: hotelGuests.idNumber,
          phone: hotelGuests.phone,
          isPrimary: hotelReservationGuests.isPrimary,
        })
        .from(hotelReservations)
        .innerJoin(hotelReservationGuests, and(eq(hotelReservationGuests.reservationId, hotelReservations._id), eq(hotelReservationGuests.status, "active")))
        .innerJoin(hotelGuests, eq(hotelGuests._id, hotelReservationGuests.guestId))
        .where(and(eq(hotelReservations.status, "in_house"), branchCondition(viewer.scope, input.locationId, hotelReservations.locationId)))
        .orderBy(asc(hotelReservations.number), asc(hotelGuests.fullName)),
      shopCountry(),
    ]);
    const reservationIds = [...new Set(staying.map((row) => String(row.reservationId)))];
    // Each booking room's room tonight: its latest active night up to today (a guest leaving today slept there last night).
    const nights = reservationIds.length
      ? await db
          .select({ reservationId: hotelRoomNights.reservationId, reservationRoomId: hotelRoomNights.reservationRoomId, night: hotelRoomNights.night, number: hotelRooms.number })
          .from(hotelRoomNights)
          .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
          .where(and(inArray(hotelRoomNights.reservationId, reservationIds), eq(hotelRoomNights.status, "active"), lte(hotelRoomNights.night, clock.today)))
      : [];
    const latest = new Map<string, { night: string; number: string; reservationId: string }>();
    for (const night of nights) {
      const key = String(night.reservationRoomId);
      const seen = latest.get(key);
      if (!seen || night.night > seen.night) latest.set(key, { night: night.night, number: night.number, reservationId: String(night.reservationId) });
    }
    const roomsOf = (reservationId: string, reservationRoomId: string | null): string => {
      if (reservationRoomId && latest.has(reservationRoomId)) return latest.get(reservationRoomId)!.number;
      return [...new Set([...latest.values()].filter((entry) => entry.reservationId === reservationId).map((entry) => entry.number))].sort().join(", ");
    };
    const rows: ReportRow[] = staying
      .filter((row) => !foreignOnly || isForeignGuest(row.nationality, country))
      .map((row) => ({
        cells: {
          hotelGuest: row.fullName,
          room: roomsOf(String(row.reservationId), row.reservationRoomId ? String(row.reservationRoomId) : null),
          hotelBooking: row.number,
          arrival: row.arrival,
          departure: row.departure,
          hotelNationality: row.nationality ?? null,
          hotelIdKind: row.idKind ? `hotel.guests.idKinds.${row.idKind}` : null,
          hotelIdNumber: row.idNumber ?? null,
          phone: row.phone ?? null,
        },
        translate: row.idKind ? ["hotelIdKind"] : [],
      }));
    const foreign = staying.filter((row) => isForeignGuest(row.nationality, country)).length;
    return {
      ...resultFrame("hotel-in-house-guests", input, viewer, clock),
      columns: IN_HOUSE_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.hotelInHouseGuests", values: { country: country ?? "—" } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelGuests", value: staying.length, kind: "number", strong: true },
        { label: "reports.columns.hotelForeignGuests", value: foreign, kind: "number" },
        { label: "reports.columns.hotelStays", value: reservationIds.length, kind: "number" },
      ],
    };
  },
});

// ------------------------------------------------------------------ deposits held

const DEPOSIT_COLUMNS: ReportColumn[] = [
  { key: "hotelBooking", kind: "text" },
  { key: "booker", kind: "text" },
  { key: "arrival", kind: "day" },
  { key: "departure", kind: "day" },
  { key: "status", kind: "text" },
  { key: "tender", kind: "text" },
  { key: "hotelReceivedOn", kind: "day" },
  { key: "amount", kind: "money" },
  { key: "hotelUsed", kind: "money" },
  { key: "refunded", kind: "money" },
  { key: "hotelLeft", kind: "money" },
];

export const hotelDepositsHeldReport = defineReport({
  key: "hotel-deposits-held",
  params: NoParams,
  async run(input, viewer, clock) {
    const found = await db
      .select({
        number: hotelReservations.number,
        booker: hotelReservations.bookerName,
        arrival: hotelReservations.arrival,
        departure: hotelReservations.departure,
        status: hotelReservations.status,
        method: hotelDeposits.method,
        receivedOn: sql<string>`to_char(${hotelDeposits.createdAt} at time zone ${clock.timezone}, 'YYYY-MM-DD')`,
        amount: hotelDeposits.amount,
        applied: hotelDeposits.appliedAmount,
        kept: hotelDeposits.keptAmount,
        refunded: hotelDeposits.refundedAmount,
      })
      .from(hotelDeposits)
      .innerJoin(hotelReservations, eq(hotelReservations._id, hotelDeposits.reservationId))
      .where(and(eq(hotelDeposits.status, "held"), branchCondition(viewer.scope, input.locationId, hotelDeposits.locationId)))
      .orderBy(asc(hotelReservations.arrival), asc(hotelReservations.number));
    const known = TENDER_KINDS as readonly string[];
    const rows: ReportRow[] = found
      .map((row) => {
        const used = round4(money(row.applied) + money(row.kept));
        const left = round4(money(row.amount) - used - money(row.refunded));
        return {
          cells: {
            hotelBooking: row.number,
            booker: row.booker,
            arrival: row.arrival,
            departure: row.departure,
            status: `hotel.booking.statuses.${row.status}`,
            tender: known.includes(row.method) ? `pos.tenders.${row.method}` : row.method,
            hotelReceivedOn: row.receivedOn,
            amount: money(row.amount),
            hotelUsed: used,
            refunded: money(row.refunded),
            hotelLeft: left,
          },
          translate: known.includes(row.method) ? ["status", "tender"] : ["status"],
          style: row.status === "checked_out" || row.status === "cancelled" || row.status === "no_show" ? ("warning" as const) : undefined,
        };
      })
      .filter((row) => Number(row.cells.hotelLeft) > 0);
    const left = sumOf(rows, "hotelLeft");
    return {
      ...resultFrame("hotel-deposits-held", input, viewer, clock),
      columns: DEPOSIT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { amount: sumOf(rows, "amount"), hotelUsed: sumOf(rows, "hotelUsed"), refunded: sumOf(rows, "refunded"), hotelLeft: left },
      notes: [{ key: "reports.notes.hotelDepositsHeld" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelLeft", value: left, kind: "money", strong: true },
        { label: "reports.columns.hotelBookings", value: new Set(rows.map((row) => row.cells.hotelBooking)).size, kind: "number" },
      ],
    };
  },
});

// ------------------------------------------------------------------ minibar

const MINIBAR_COLUMNS: ReportColumn[] = [
  { key: "item", kind: "text" },
  { key: "quantity", kind: "number" },
  { key: "amount", kind: "money" },
  { key: "hotelRooms", kind: "number" },
];

export const hotelMinibarReport = defineReport({
  key: "hotel-minibar",
  params: NoParams,
  async run(input, viewer, clock) {
    const { start, end } = periodInstants(periodOf(input, clock), clock.timezone);
    const counts = await db
      .select({ roomId: hotelMinibarCounts.roomId, lines: hotelMinibarCounts.lines })
      .from(hotelMinibarCounts)
      .where(
        and(
          ne(hotelMinibarCounts.status, "void"),
          gte(hotelMinibarCounts.createdAt, start),
          lt(hotelMinibarCounts.createdAt, end),
          branchCondition(viewer.scope, input.locationId, hotelMinibarCounts.locationId),
        ),
      );
    const items = minibarByItem(counts.map((count) => ({ roomId: String(count.roomId), lines: count.lines ?? [] })));
    const rows: ReportRow[] = items.map((item) => ({ cells: { item: item.name, quantity: item.quantity, amount: item.amount, hotelRooms: item.rooms } }));
    const amount = sumOf(rows, "amount");
    return {
      ...resultFrame("hotel-minibar", input, viewer, clock),
      columns: MINIBAR_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { quantity: sumOf(rows, "quantity"), amount },
      notes: [{ key: "reports.notes.hotelMinibar", values: { counts: counts.length } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.amount", value: amount, kind: "money", strong: true },
        { label: "reports.columns.hotelMinibarCounts", value: counts.length, kind: "number" },
      ],
    };
  },
});
