import { defineReport, NoParams, resultFrame } from "../../reports/report-module";
import type { ReportClock, ReportViewer } from "../../reports/report-context";
import type { ReportInput } from "../../reports/report-query";
import type { ReportColumn, ReportNote, ReportRow } from "../../reports/report-types";
import { folioReconciliation } from "./folio-reconciliation";
import { pmsReport, type PmsQuery } from "./pms-reports";
import { pmsWindow } from "./pms-export-rules";

/**
 * BT Wave 3 Lane H6 (D-790, posmic d71427c3e): the PMS reports in the report catalog (reports/report-catalog.ts, group `hotel`,
 * key `hotel.reports`, feature `bt:hotel.pms`), so each one is read, exported as CSV, PDF and Excel through the
 * report path every other report takes: the same rows on the screen and in both files. The figures are pms-reports.ts' and
 * folio-reconciliation.ts', read for the report's period (the catalogue's inclusive `to` becomes the exclusive `toDay`; a period
 * over 366 nights reads its last 366, with a note) and its branch.
 */

const queryOf = (input: ReportInput, clock: ReportClock): { query: PmsQuery; notes: ReportNote[] } => {
  const window = pmsWindow(input.period ? { from: input.period.from, to: input.period.to } : null, clock.today);
  return { query: { locationId: input.locationId, fromDay: window.fromDay, toDay: window.toDay }, notes: window.cut ? [{ key: "reports.notes.hotelPeriodCut", values: { from: window.fromDay } }] : [] };
};

const asOps = (viewer: ReportViewer) => ({ userId: viewer.userId, name: viewer.name, permissions: viewer.permissions, scope: viewer.scope });

const OCCUPANCY_COLUMNS: ReportColumn[] = [
  { key: "night", kind: "day" },
  { key: "roomNights", kind: "number" },
  { key: "outOfOrderNights", kind: "number" },
  { key: "availableNights", kind: "number" },
  { key: "soldNights", kind: "number" },
  { key: "occupancyPercent", kind: "percent" },
  { key: "roomRevenue", kind: "money" },
  { key: "adr", kind: "money" },
  { key: "revpar", kind: "money" },
  { key: "arrivals", kind: "number" },
  { key: "departures", kind: "number" },
];

export const hotelOccupancyReport = defineReport({
  key: "hotel-occupancy",
  params: NoParams,
  async run(input, viewer, clock) {
    const { query, notes } = queryOf(input, clock);
    const report = await pmsReport(query, asOps(viewer));
    const rows: ReportRow[] = report.byNight.map((night) => ({
      cells: {
        night: night.night,
        roomNights: night.roomNights,
        outOfOrderNights: night.outOfOrderNights,
        availableNights: night.availableNights,
        soldNights: night.soldNights,
        occupancyPercent: night.occupancyPercent,
        roomRevenue: night.revenue,
        adr: night.adr,
        revpar: night.revpar,
        arrivals: night.arrivals,
        departures: night.departures,
      },
    }));
    const whole = report.whole;
    return {
      ...resultFrame("hotel-occupancy", input, viewer, clock),
      columns: OCCUPANCY_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: {
        roomNights: whole.roomNights,
        outOfOrderNights: whole.outOfOrderNights,
        availableNights: whole.availableNights,
        soldNights: whole.soldNights,
        occupancyPercent: whole.occupancyPercent,
        roomRevenue: whole.revenue,
        adr: whole.adr,
        revpar: whole.revpar,
        arrivals: report.movement.arrivals,
        departures: report.movement.departures,
      },
      notes: [{ key: "reports.notes.hotelOccupancy" }, ...notes],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.occupancyPercent", value: whole.occupancyPercent, kind: "percent", strong: true },
        { label: "reports.columns.adr", value: whole.adr, kind: "money" },
        { label: "reports.columns.revpar", value: whole.revpar, kind: "money" },
      ],
    };
  },
});

const MOVEMENT_COLUMNS: ReportColumn[] = [
  { key: "what", kind: "text" },
  { key: "number", kind: "text" },
  { key: "booker", kind: "text" },
  { key: "arrival", kind: "day" },
  { key: "departure", kind: "day" },
  { key: "status", kind: "text" },
  { key: "roomTotal", kind: "money" },
];

export const hotelMovementReport = defineReport({
  key: "hotel-movement",
  params: NoParams,
  async run(input, viewer, clock) {
    const { query, notes } = queryOf(input, clock);
    const report = await pmsReport(query, asOps(viewer));
    const line = (what: string) => (booking: (typeof report.movement.noShowList)[number]): ReportRow => ({
      cells: { what, number: booking.number, booker: booking.bookerName, arrival: booking.arrival, departure: booking.departure, status: booking.status, roomTotal: booking.roomTotal },
      translate: ["what"],
    });
    const rows = [...report.movement.noShowList.map(line("reports.values.hotelNoShow")), ...report.movement.cancellationList.map(line("reports.values.hotelCancelled"))];
    return {
      ...resultFrame("hotel-movement", input, viewer, clock),
      columns: MOVEMENT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { roomTotal: Math.round(rows.reduce((sum, row) => sum + Number(row.cells.roomTotal ?? 0), 0) * 10000) / 10000 },
      notes: [{ key: "reports.notes.hotelMovement", values: { arrivals: report.movement.arrivals, departures: report.movement.departures, noShows: report.movement.noShows, cancellations: report.movement.cancellations } }, ...notes],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.arrivals", value: report.movement.arrivals, kind: "number", strong: true },
        { label: "reports.columns.departures", value: report.movement.departures, kind: "number" },
        { label: "reports.columns.noShows", value: report.movement.noShows, kind: "number" },
        { label: "reports.columns.cancellations", value: report.movement.cancellations, kind: "number" },
      ],
    };
  },
});

const HOUSEKEEPING_COLUMNS: ReportColumn[] = [
  { key: "housekeeper", kind: "text" },
  { key: "tasksDone", kind: "number" },
  { key: "averageCleaningMinutes", kind: "number" },
];

export const hotelHousekeepingReport = defineReport({
  key: "hotel-housekeeping",
  params: NoParams,
  async run(input, viewer, clock) {
    const { query, notes } = queryOf(input, clock);
    const report = await pmsReport(query, asOps(viewer));
    const hk = report.housekeeping;
    const rows: ReportRow[] = hk.byStaff.map((person) => ({ cells: { housekeeper: person.name, tasksDone: person.tasksDone, averageCleaningMinutes: person.averageCleaningMinutes } }));
    return {
      ...resultFrame("hotel-housekeeping", input, viewer, clock),
      columns: HOUSEKEEPING_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { tasksDone: hk.tasksDone, averageCleaningMinutes: hk.averageCleaningMinutes },
      notes: [{ key: "reports.notes.hotelHousekeeping", values: { inspected: hk.inspected, reopened: hk.reopened, wait: hk.averageInspectionWaitMinutes ?? 0 } }, ...notes],
      totalRows: rows.length,
    };
  },
});

const OUT_OF_ORDER_COLUMNS: ReportColumn[] = [
  { key: "room", kind: "text" },
  { key: "nights", kind: "number" },
  { key: "reason", kind: "text" },
];

export const hotelOutOfOrderReport = defineReport({
  key: "hotel-out-of-order",
  params: NoParams,
  async run(input, viewer, clock) {
    const { query, notes } = queryOf(input, clock);
    const report = await pmsReport(query, asOps(viewer));
    const rows: ReportRow[] = report.outOfOrder.map((room) => ({ cells: { room: room.number, nights: room.nights, reason: room.reasons.join("; ") } }));
    return {
      ...resultFrame("hotel-out-of-order", input, viewer, clock),
      columns: OUT_OF_ORDER_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { nights: rows.reduce((sum, row) => sum + Number(row.cells.nights ?? 0), 0) },
      notes,
      totalRows: rows.length,
    };
  },
});

const RECONCILIATION_COLUMNS: ReportColumn[] = [
  { key: "what", kind: "text" },
  { key: "reference", kind: "text" },
  { key: "detail", kind: "text" },
  { key: "expected", kind: "money" },
  { key: "actual", kind: "money" },
  { key: "difference", kind: "money" },
];

export const hotelFolioReconciliationReport = defineReport({
  key: "hotel-folio-reconciliation",
  params: NoParams,
  async run(input, viewer, clock) {
    const { query, notes } = queryOf(input, clock);
    const report = await folioReconciliation(query, asOps(viewer));
    const checkRows: ReportRow[] = report.checks.map((entry) => ({
      cells: { what: `reports.values.hotelCheck.${entry.key}`, reference: null, detail: entry.matches ? "reports.values.hotelMatches" : "reports.values.hotelDiffers", expected: entry.expected, actual: entry.actual, difference: entry.difference },
      translate: ["what", "detail"],
      style: entry.matches ? undefined : "warning",
    }));
    const differenceRows: ReportRow[] = report.differences.map((entry) => ({
      cells: { what: `reports.values.hotelDifference.${entry.kind}`, reference: entry.reference, detail: entry.detail, expected: entry.expected, actual: entry.actual, difference: entry.difference },
      translate: ["what"],
      style: "muted",
    }));
    const rows = [...checkRows, ...differenceRows];
    return {
      ...resultFrame("hotel-folio-reconciliation", input, viewer, clock),
      columns: RECONCILIATION_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [
        { key: "reports.notes.hotelFolioReconciliation", values: { journal: report.ledger.journal, events: report.ledger.events, unposted: report.ledger.unpostedRows, openFolios: report.ledger.openFolioCount, held: report.ledger.heldDeposits } },
        ...(report.totalDifferences > report.differences.length ? [{ key: "reports.notes.hotelDifferencesCut", values: { shown: report.differences.length, total: report.totalDifferences } }] : []),
        ...notes,
      ],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.hotelChecksMatching", value: report.checks.filter((entry) => entry.matches).length, kind: "number", strong: true },
        { label: "reports.columns.hotelDifferences", value: report.totalDifferences, kind: "number" },
      ],
    };
  },
});
