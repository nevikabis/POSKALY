import * as z from "zod";
import type { ReportClock, ReportViewer } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportInput } from "@/lib/reports/report-query";
import type { ReportCell, ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { equipmentOutIn } from "../logistics/equipment";
import { round4 } from "../logistics/logistics-access";
import { eventMargins, instalmentsDue, revenueByMonth, revenueByPackage, upcomingSessions, type CateringReportQuery } from "./catering-report-data";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 18): the five catering reports in the report catalog (reports/
 * report-catalog.ts, group `operations`, key `catering.reports`, plan feature `catering`: the whole module, so a shop without
 * the module neither lists nor reads them), each read on the screen and exported as CSV and PDF through the report path every
 * other report takes. The figures are catering-report-data.ts'; a row opens its event.
 */

const EVENT_HREF = (eventId: string) => `/catering/events/${eventId}`;

const queryOf = (input: ReportInput, clock: ReportClock): CateringReportQuery => ({
  from: input.period?.from ?? clock.today,
  to: input.period?.to ?? clock.today,
  locationId: input.locationId,
  timezone: clock.timezone,
  today: clock.today,
});

const scopeOf = (viewer: ReportViewer) => ({ scope: { locationIds: viewer.scope.locationIds } });
const sum = (rows: readonly ReportRow[], key: string) => round4(rows.reduce((total, row) => total + Number(row.cells[key] ?? 0), 0));

// ── Upcoming events ────────────────────────────────────────────────────────────────────────

const UPCOMING_COLUMNS: ReportColumn[] = [
  { key: "day", kind: "day" },
  { key: "cateringServeAt", kind: "text" },
  { key: "cateringEvent", kind: "text" },
  { key: "customer", kind: "text" },
  { key: "cateringEventType", kind: "text" },
  { key: "cateringSession", kind: "text" },
  { key: "cateringVenue", kind: "text" },
  { key: "cateringGuestsExpected", kind: "number" },
  { key: "cateringGuestsGuaranteed", kind: "number" },
  { key: "status", kind: "text" },
  { key: "cateringLogistics", kind: "text" },
];

export const cateringUpcomingEventsReport = defineReport({
  key: "catering-upcoming-events",
  params: NoParams,
  async run(input, viewer, clock) {
    const sessions = await upcomingSessions(queryOf(input, clock), scopeOf(viewer));
    const rows: ReportRow[] = sessions.map((session) => {
      const missing = [!session.vehicleSet && "reports.values.cateringNoVehicle", session.equipmentLines === 0 && "reports.values.cateringNoEquipment", session.staffHeads === 0 && "reports.values.cateringNoStaff"].filter(Boolean) as string[];
      return {
        cells: {
          day: session.serveDate,
          cateringServeAt: session.serveAt,
          cateringEvent: session.eventNumber,
          customer: session.customerName ?? session.contactPhone,
          cateringEventType: session.eventType,
          cateringSession: session.sessionName,
          cateringVenue: session.venue,
          cateringGuestsExpected: session.guestsExpected,
          cateringGuestsGuaranteed: session.guestsGuaranteed,
          status: `reports.values.cateringStatus.${session.eventStatus}`,
          cateringLogistics: missing.length ? missing[0]! : "reports.values.cateringLogisticsSet",
        },
        translate: ["status", "cateringLogistics"],
        href: EVENT_HREF(session.eventId),
        style: session.eventStatus === "inquiry" || session.eventStatus === "quoted" ? "muted" : missing.length ? "warning" : undefined,
      };
    });
    const events = new Set(sessions.map((session) => session.eventId)).size;
    return {
      ...resultFrame("catering-upcoming-events", input, viewer, clock),
      columns: UPCOMING_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { cateringGuestsExpected: sum(rows, "cateringGuestsExpected"), cateringGuestsGuaranteed: sum(rows, "cateringGuestsGuaranteed") },
      notes: [{ key: "reports.notes.cateringUpcoming" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.cateringSessions", value: sessions.length, kind: "number", strong: true },
        { label: "reports.columns.cateringEvents", value: events, kind: "number" },
        { label: "reports.columns.cateringGuestsExpected", value: sum(rows, "cateringGuestsExpected"), kind: "number" },
      ],
    };
  },
});

// ── Instalments due ────────────────────────────────────────────────────────────────────────

const INSTALMENT_COLUMNS: ReportColumn[] = [
  { key: "dueDate", kind: "day" },
  { key: "cateringEvent", kind: "text" },
  { key: "customer", kind: "text" },
  { key: "phone", kind: "text" },
  { key: "cateringFirstServe", kind: "day" },
  { key: "amount", kind: "money" },
  { key: "paid", kind: "money" },
  { key: "due", kind: "money" },
  { key: "cateringDaysOverdue", kind: "number" },
];

export const cateringInstalmentsDueReport = defineReport({
  key: "catering-instalments-due",
  params: NoParams,
  async run(input, viewer, clock) {
    const instalments = await instalmentsDue(queryOf(input, clock), scopeOf(viewer));
    const rows: ReportRow[] = instalments.map((row) => ({
      cells: {
        dueDate: row.dueDate,
        cateringEvent: row.eventNumber,
        customer: row.customerName,
        phone: row.contactPhone,
        cateringFirstServe: row.firstServeDate,
        amount: row.amount,
        paid: row.paid,
        due: row.balance,
        cateringDaysOverdue: row.daysOverdue,
      },
      href: EVENT_HREF(row.eventId),
      style: row.daysOverdue > 0 ? "warning" : undefined,
    }));
    const overdue = instalments.filter((row) => row.daysOverdue > 0);
    return {
      ...resultFrame("catering-instalments-due", input, viewer, clock),
      columns: INSTALMENT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { amount: sum(rows, "amount"), paid: sum(rows, "paid"), due: sum(rows, "due") },
      notes: [{ key: "reports.notes.cateringInstalments", values: { to: queryOf(input, clock).to } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.due", value: sum(rows, "due"), kind: "money", strong: true },
        { label: "reports.columns.cateringOverdueCount", value: overdue.length, kind: "number" },
        { label: "reports.columns.cateringOverdueAmount", value: round4(overdue.reduce((total, row) => total + row.balance, 0)), kind: "money" },
      ],
    };
  },
});

// ── Revenue by month or by package ─────────────────────────────────────────────────────────

const REVENUE_PARAMS = z.object({ groupBy: z.enum(["month", "package"]).default("month") });

const MONTH_COLUMNS: ReportColumn[] = [
  { key: "month", kind: "month" },
  { key: "cateringEvents", kind: "number" },
  { key: "cateringGuests", kind: "number" },
  { key: "cateringRevenue", kind: "money" },
  { key: "cateringPerGuest", kind: "money" },
];

const PACKAGE_COLUMNS: ReportColumn[] = [
  { key: "cateringPackage", kind: "text" },
  { key: "cateringSessions", kind: "number" },
  { key: "cateringGuests", kind: "number" },
  { key: "cateringRevenue", kind: "money" },
  { key: "cateringPerGuest", kind: "money" },
];

export const cateringRevenueReport = defineReport({
  key: "catering-revenue",
  params: REVENUE_PARAMS,
  async run(input, viewer, clock) {
    const query = queryOf(input, clock);
    if (input.params.groupBy === "package") {
      const packages = await revenueByPackage(query, scopeOf(viewer));
      const rows: ReportRow[] = packages.map((row) => ({
        cells: { cateringPackage: row.packageId ? row.name : "reports.values.cateringDishesAndExtras", cateringSessions: row.sessions, cateringGuests: row.packageId ? row.guests : null, cateringRevenue: row.revenue, cateringPerGuest: row.packageId ? row.perGuest : null },
        translate: row.packageId ? undefined : ["cateringPackage"],
      }));
      return {
        ...resultFrame("catering-revenue", input, viewer, clock),
        columns: PACKAGE_COLUMNS,
        rows: rows.slice(0, input.limit),
        totals: { cateringRevenue: sum(rows, "cateringRevenue") } as Record<string, ReportCell>,
        notes: [{ key: "reports.notes.cateringRevenuePackage" }],
        totalRows: rows.length,
      };
    }
    const months = await revenueByMonth(query, scopeOf(viewer));
    const rows: ReportRow[] = months.map((row) => ({ cells: { month: row.month, cateringEvents: row.events, cateringGuests: row.guests, cateringRevenue: row.revenue, cateringPerGuest: row.perGuest } }));
    const revenue = sum(rows, "cateringRevenue");
    const guests = sum(rows, "cateringGuests");
    return {
      ...resultFrame("catering-revenue", input, viewer, clock),
      columns: MONTH_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { cateringEvents: sum(rows, "cateringEvents"), cateringGuests: guests, cateringRevenue: revenue, cateringPerGuest: guests > 0 ? round4(revenue / guests) : 0 },
      notes: [{ key: "reports.notes.cateringRevenueMonth" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.cateringRevenue", value: revenue, kind: "money", strong: true },
        { label: "reports.columns.cateringEvents", value: sum(rows, "cateringEvents"), kind: "number" },
        { label: "reports.columns.cateringPerGuest", value: guests > 0 ? round4(revenue / guests) : 0, kind: "money" },
      ],
    };
  },
});

// ── Event margin ───────────────────────────────────────────────────────────────────────────

const MARGIN_COLUMNS: ReportColumn[] = [
  { key: "cateringEvent", kind: "text" },
  { key: "customer", kind: "text" },
  { key: "cateringLastServe", kind: "day" },
  { key: "cateringGuests", kind: "number" },
  { key: "cateringRevenue", kind: "money" },
  { key: "cateringMaterial", kind: "money" },
  { key: "cateringLabour", kind: "money" },
  { key: "cateringTransport", kind: "money" },
  { key: "cateringEquipmentLoss", kind: "money" },
  { key: "cateringOtherCost", kind: "money" },
  { key: "cost", kind: "money" },
  { key: "margin", kind: "money" },
  { key: "marginPercent", kind: "percent" },
];

export const cateringEventMarginReport = defineReport({
  key: "catering-event-margin",
  params: NoParams,
  async run(input, viewer, clock) {
    const events = await eventMargins(queryOf(input, clock), scopeOf(viewer));
    const rows: ReportRow[] = events.map((row) => ({
      cells: {
        cateringEvent: row.eventNumber,
        customer: row.customerName,
        cateringLastServe: row.lastServeDate,
        cateringGuests: row.guests,
        cateringRevenue: row.revenue,
        cateringMaterial: row.material,
        cateringLabour: row.labour,
        cateringTransport: row.transport,
        cateringEquipmentLoss: row.equipment,
        cateringOtherCost: row.other,
        cost: row.cost,
        margin: row.margin,
        marginPercent: row.marginPercent,
      },
      href: EVENT_HREF(row.eventId),
      style: row.margin < 0 ? "warning" : row.billed ? undefined : "muted",
    }));
    const revenue = sum(rows, "cateringRevenue");
    const margin = sum(rows, "margin");
    const marginPercent = revenue > 0 ? Math.round((margin / revenue) * 10_000) / 100 : null;
    return {
      ...resultFrame("catering-event-margin", input, viewer, clock),
      columns: MARGIN_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: {
        cateringGuests: sum(rows, "cateringGuests"),
        cateringRevenue: revenue,
        cateringMaterial: sum(rows, "cateringMaterial"),
        cateringLabour: sum(rows, "cateringLabour"),
        cateringTransport: sum(rows, "cateringTransport"),
        cateringEquipmentLoss: sum(rows, "cateringEquipmentLoss"),
        cateringOtherCost: sum(rows, "cateringOtherCost"),
        cost: sum(rows, "cost"),
        margin,
        marginPercent,
      },
      notes: [{ key: "reports.notes.cateringMargin", values: { unbilled: events.filter((row) => !row.billed).length } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.margin", value: margin, kind: "money", strong: true },
        { label: "reports.columns.marginPercent", value: marginPercent, kind: "percent" },
        { label: "reports.columns.cateringRevenue", value: revenue, kind: "money" },
        { label: "reports.columns.cost", value: sum(rows, "cost"), kind: "money" },
      ],
    };
  },
});

// ── Equipment out ──────────────────────────────────────────────────────────────────────────

const EQUIPMENT_COLUMNS: ReportColumn[] = [
  { key: "product", kind: "text" },
  { key: "sku", kind: "text" },
  { key: "cateringEvent", kind: "text" },
  { key: "cateringSession", kind: "text" },
  { key: "customer", kind: "text" },
  { key: "branch", kind: "text" },
  { key: "cateringOutAt", kind: "datetime" },
  { key: "cateringDueBackAt", kind: "datetime" },
  { key: "cateringAllocated", kind: "number" },
  { key: "cateringCameBack", kind: "number" },
  { key: "cateringStillOut", kind: "number" },
];

export const cateringEquipmentOutReport = defineReport({
  key: "catering-equipment-out",
  params: z.object({ equipmentShow: z.enum(["all", "overdue"]).default("all") }),
  async run(input, viewer, clock) {
    const out = await equipmentOutIn({ locationId: input.locationId, overdueOnly: input.params.equipmentShow === "overdue", limit: 500 }, scopeOf(viewer));
    const rows: ReportRow[] = out.map((row) => ({
      cells: {
        product: row.variantName ? `${row.productName} · ${row.variantName}` : row.productName,
        sku: row.sku,
        cateringEvent: row.eventNumber,
        cateringSession: row.sessionName,
        customer: row.customerName,
        branch: row.locationName,
        cateringOutAt: row.outAt,
        cateringDueBackAt: row.dueBackAt,
        cateringAllocated: row.qty,
        cateringCameBack: round4(row.returnedQty + row.damagedQty + row.lostQty),
        cateringStillOut: row.outstanding,
      },
      href: EVENT_HREF(row.eventId),
      style: row.overdue ? "warning" : undefined,
    }));
    const overdue = out.filter((row) => row.overdue).length;
    return {
      ...resultFrame("catering-equipment-out", input, viewer, clock),
      columns: EQUIPMENT_COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: { cateringAllocated: sum(rows, "cateringAllocated"), cateringCameBack: sum(rows, "cateringCameBack"), cateringStillOut: sum(rows, "cateringStillOut") },
      notes: [{ key: "reports.notes.cateringEquipmentOut", values: { overdue } }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.cateringStillOut", value: sum(rows, "cateringStillOut"), kind: "number", strong: true },
        { label: "reports.columns.cateringOverdueCount", value: overdue, kind: "number" },
      ],
    };
  },
});
