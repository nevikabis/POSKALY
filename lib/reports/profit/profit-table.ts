import "server-only";

import type { ReportColumn, ReportNote } from "@/lib/reports/report-types";
import { marginOf, type FactTotals } from "@/lib/reports/sales/sale-facts";

/**
 * The profit columns: net sales (after returns, before tax), the cost of
 * the units sold where it is known, the margin on that costed part, its
 * percent, and the cost coverage — how much of the net sales had a cost. A
 * row with no costed sales says "margin unknown" rather than showing the
 * whole sale as profit: an unknown cost is never 0 (I1's rule).
 */

export const PROFIT_COLUMNS: ReportColumn[] = [
  { key: "qty", kind: "number" },
  { key: "net", kind: "money" },
  { key: "cost", kind: "money" },
  { key: "margin", kind: "money" },
  { key: "marginPercent", kind: "percent" },
  { key: "coverage", kind: "percent" },
];

export function profitCells(row: FactTotals, currency: string) {
  const { margin, marginPercent, coverage } = marginOf(row, currency);
  return {
    qty: row.qty,
    net: row.net,
    cost: margin === null ? null : row.cost,
    margin: margin === null ? "reports.values.marginUnknown" : margin,
    marginPercent,
    coverage,
  };
}

/** Rows whose margin is the "unknown" key need it translated. */
export function profitTranslate(cells: ReturnType<typeof profitCells>): string[] | undefined {
  return typeof cells.margin === "string" ? ["margin"] : undefined;
}

/**
 * What the margin is, and why the P&L's gross profit can differ (G4): the
 * books cost only stock items at the ledger's cost, keep a damaged return's
 * cost, and add stock adjustments, purchase price differences and the true-up
 * of stock sold below zero. Nothing reconciles the two line by line.
 */
export const PROFIT_NOTES: ReportNote[] = [{ key: "reports.notes.profit" }, { key: "reports.notes.profitVsBooks" }];
