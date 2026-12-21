import { and, eq, gte, isNotNull, like, lt, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelFolios, saleLines, sales } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "../../reports/report-context";
import { defineReport, NoParams, resultFrame } from "../../reports/report-module";
import type { ReportColumn, ReportRow } from "../../reports/report-types";
import { round4 } from "./folio-reconciliation-rules";

/** The final bill's service charge line (folio-bill.ts: "Service charge (n%)"), kept as the sale line's note in Posify (folio-product.ts). */
export const SERVICE_CHARGE_LABEL = "Service charge (";

/**
 * D-844 (a hotel's Money tab): the service charge the hotel's final bills took, by the day each folio was billed (the shop's
 * calendar), in the report catalog (group `hotel`, key `hotel.reports`, plan feature `hotel.pms`). The charge is the final
 * bill's own sale line (folio-bill.ts: "Service charge (n%)", never a folio line), so it is read from the bills' sales: the
 * charge before VAT (the line's taxable amount, else its quantity times its price), the VAT on it, and both together. A bill
 * whose sale was voided is not counted; a later credit note (bill-corrections.ts) is the books', not this list's.
 *
 * What the staff are paid out of it is the payroll's or an expense's: this list says how much there is to share.
 */

export interface ServiceChargeLine {
  day: string;
  folioId: string;
  qty: number;
  unitPrice: number;
  taxable: number | null;
  tax: number | null;
}

export interface ServiceChargeDay {
  day: string;
  bills: number;
  serviceCharge: number;
  tax: number;
  total: number;
}

/** The bills' service charge lines summed by the day they were billed, the days in order (pure). */
export function serviceChargeByDay(lines: readonly ServiceChargeLine[]): ServiceChargeDay[] {
  const byDay = new Map<string, { folios: Set<string>; serviceCharge: number; tax: number }>();
  for (const line of lines) {
    const entry = byDay.get(line.day) ?? { folios: new Set<string>(), serviceCharge: 0, tax: 0 };
    entry.folios.add(line.folioId);
    entry.serviceCharge = round4(entry.serviceCharge + (line.taxable ?? line.qty * line.unitPrice));
    entry.tax = round4(entry.tax + (line.tax ?? 0));
    byDay.set(line.day, entry);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, entry]) => ({ day, bills: entry.folios.size, serviceCharge: entry.serviceCharge, tax: entry.tax, total: round4(entry.serviceCharge + entry.tax) }));
}

const COLUMNS: ReportColumn[] = [
  { key: "day", kind: "day" },
  { key: "bills", kind: "number" },
  { key: "serviceCharge", kind: "money" },
  { key: "tax", kind: "money" },
  { key: "total", kind: "money" },
];

const numeric = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export const hotelServiceChargeReport = defineReport({
  key: "hotel-service-charge",
  params: NoParams,
  async run(input, viewer, clock) {
    const period = input.period ? { from: input.period.from, to: input.period.to } : { from: clock.today, to: clock.today };
    const { start, end } = periodInstants(period, clock.timezone);
    const found = await db
      .select({
        day: sql<string>`to_char(${hotelFolios.billedAt} at time zone ${clock.timezone}, 'YYYY-MM-DD')`,
        folioId: hotelFolios._id,
        qty: saleLines.qty,
        unitPrice: saleLines.unitPrice,
        taxable: saleLines.taxable,
        tax: saleLines.tax,
      })
      .from(hotelFolios)
      .innerJoin(sales, eq(sales._id, hotelFolios.finalSaleId))
      .innerJoin(saleLines, eq(saleLines.saleId, sales._id))
      .where(
        and(
          isNotNull(hotelFolios.finalSaleId),
          gte(hotelFolios.billedAt, start),
          lt(hotelFolios.billedAt, end),
          ne(sales.status, "voided"),
          like(saleLines.note, `${SERVICE_CHARGE_LABEL}%`),
          branchCondition(viewer.scope, input.locationId, hotelFolios.locationId),
        ),
      );
    const days = serviceChargeByDay(
      found.map((line) => ({ day: line.day, folioId: line.folioId, qty: Number(line.qty), unitPrice: Number(line.unitPrice), taxable: numeric(line.taxable), tax: numeric(line.tax) })),
    );
    const rows: ReportRow[] = days.map((day) => ({ cells: { day: day.day, bills: day.bills, serviceCharge: day.serviceCharge, tax: day.tax, total: day.total } }));
    const totals = {
      bills: days.reduce((sum, day) => sum + day.bills, 0),
      serviceCharge: round4(days.reduce((sum, day) => sum + day.serviceCharge, 0)),
      tax: round4(days.reduce((sum, day) => sum + day.tax, 0)),
      total: round4(days.reduce((sum, day) => sum + day.total, 0)),
    };
    return {
      ...resultFrame("hotel-service-charge", input, viewer, clock),
      columns: COLUMNS,
      rows: rows.slice(0, input.limit),
      totals,
      notes: [{ key: "reports.notes.hotelServiceCharge" }],
      totalRows: rows.length,
      stats: [
        { label: "reports.columns.serviceCharge", value: totals.serviceCharge, kind: "money", strong: true },
        { label: "reports.columns.tax", value: totals.tax, kind: "money" },
        { label: "reports.columns.bills", value: totals.bills, kind: "number" },
      ],
    };
  },
});
