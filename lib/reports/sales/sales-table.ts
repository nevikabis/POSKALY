import "server-only";

import { addDays } from "@/lib/dates/business-time";
import { monthsBetween } from "@/lib/accounting/statements/statement-period";
import type { ReportClock, ReportViewer } from "@/lib/reports/report-context";
import type { ReportInput } from "@/lib/reports/report-query";
import { resultFrame } from "@/lib/reports/report-module";
import type { ReportKey } from "@/lib/reports/report-catalog";
import type { ReportColumn, ReportNote, ReportResult, ReportRow } from "@/lib/reports/report-types";
import { collectedOf, foldSaleFactsBy, NO_FACTS, type FactGroup, type FactRow, type FactTotals } from "@/lib/reports/sales/sale-facts";

/**
 * The sales reports' shared table: one row per group (a day, a product, a
 * cashier…) with how many sales, how many units, the net sales after
 * returns, the returns, the tax, then the money — collected in the period
 * (on the day it came in), and the due the period added (net + tax −
 * collected; below zero when older dues were paid off). The totals line is
 * its own fold over every fact, so a sale with lines in three product rows
 * counts once in the total.
 */

export const SALES_COLUMNS: ReportColumn[] = [
  { key: "sales", kind: "number" },
  { key: "qty", kind: "number" },
  { key: "net", kind: "money" },
  { key: "returns", kind: "money" },
  { key: "tax", kind: "money" },
  { key: "collected", kind: "money" },
  { key: "due", kind: "money", label: "reports.columns.dueAdded" },
];

export function salesCells(row: FactTotals, currency: string) {
  return {
    sales: row.sales,
    qty: row.qty,
    net: row.net,
    returns: row.returns,
    tax: row.tax,
    collected: collectedOf(row, currency),
    due: row.due,
  };
}

export const SALES_NOTE: ReportNote = { key: "reports.notes.collected" };
/** R4: where a voided sale counts. */
export const VOIDS_NOTE: ReportNote = { key: "reports.notes.voids" };

export interface SalesTableSpec {
  key: ReportKey;
  group: FactGroup;
  /** The columns naming the row, before the sales columns. */
  labelColumns: ReportColumn[];
  /** The naming cells of each row (names looked up once for all rows). */
  label: (rows: FactRow[]) => Promise<(row: FactRow) => Pick<ReportRow, "cells" | "href" | "translate">>;
  /** Extra columns after the sales columns, and their cells. */
  extraColumns?: ReportColumn[];
  extraCells?: (row: FactRow) => ReportRow["cells"];
  notes?: ReportNote[];
}

/** Every day, month or hour of the period, so a quiet one shows as a zero rather than missing. */
function filledTimeRows(group: FactGroup, rows: FactRow[], input: ReportInput): FactRow[] {
  if (!input.period || !["day", "month", "hour"].includes(group)) return rows;
  const byKey = new Map(rows.map((row) => [String(row.key), row]));
  const keys: Array<string | number> = [];
  if (group === "hour") for (let hour = 0; hour < 24; hour += 1) keys.push(hour);
  else if (group === "month") keys.push(...monthsBetween(input.period.from, input.period.to));
  else for (let day = input.period.from; day <= input.period.to; day = addDays(day, 1)) keys.push(day);
  return keys.map((key) => byKey.get(String(key)) ?? { key, ...NO_FACTS });
}

export async function salesTable(
  spec: SalesTableSpec,
  input: ReportInput,
  viewer: ReportViewer,
  clock: ReportClock,
): Promise<ReportResult> {
  const period = input.period!;
  const window = { period, timezone: clock.timezone, locationId: input.locationId };
  const folds = await foldSaleFactsBy(window, viewer, [spec.group, "all"], clock.currency);
  const grouped = folds[spec.group];
  const [all] = folds.all;
  const time = ["day", "month", "hour"].includes(spec.group);
  const ordered = time
    ? filledTimeRows(spec.group, grouped, input).sort((a, b) => (Number(a.key) - Number(b.key)) || String(a.key).localeCompare(String(b.key)))
    : grouped.sort((a, b) => b.net - a.net || String(a.name ?? "").localeCompare(String(b.name ?? "")));
  const shown = ordered.slice(0, input.limit);
  const name = await spec.label(shown);
  const rows: ReportRow[] = shown.map((row) => {
    const labelled = name(row);
    return {
      ...labelled,
      cells: { ...labelled.cells, ...salesCells(row, clock.currency), ...(spec.extraCells?.(row) ?? {}) },
    };
  });
  const totals = all ?? NO_FACTS;
  return {
    ...resultFrame(spec.key, input, viewer, clock),
    columns: [...spec.labelColumns, ...SALES_COLUMNS, ...(spec.extraColumns ?? [])],
    rows,
    totals: { ...salesCells(totals, clock.currency), ...(spec.extraCells?.({ ...totals, key: null }) ?? {}) },
    notes: [SALES_NOTE, VOIDS_NOTE, ...(spec.notes ?? [])],
    totalRows: ordered.length,
  };
}
