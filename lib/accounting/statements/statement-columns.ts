import { quantizeToCurrency } from "@/lib/intl/money";
import { isComparisonView, type StatementView } from "@/lib/accounting/statements/statement-period";
import { COMPARE_COLUMN, type ColumnKey } from "@/lib/accounting/statements/statement-shapes";

/**
 * A statement's columns under its view (the 2026-10-19 statements review,
 * gaps 2 and 3), the same for a screen and its file: the total; a column per
 * branch or month, then the total; or the period (or day) asked for beside
 * the one it is compared with, the change and the change in percent.
 *
 * Runtime-free.
 */

/** Which views each statement offers. */
export const STATEMENT_VIEW_OPTIONS = {
  profitAndLoss: ["total", "branches", "months", "previous", "last_year"],
  expenses: ["total", "branches", "months", "previous", "last_year"],
  balanceSheet: ["total", "previous", "last_year"],
  cashFlow: ["total", "months", "previous", "last_year"],
  changesInEquity: ["total", "months", "previous", "last_year"],
} as const satisfies Record<string, readonly StatementView[]>;

export interface StatementColumn {
  key: ColumnKey;
  kind: "branch" | "month" | "current" | "compare";
  /** A branch's name ("" for lines with no branch), or a month ("2026-09"); empty for a comparison's sides. */
  name: string;
  /** The days the column reads: a month, a comparison's period. A balance sheet's day is `to` alone. */
  from?: string;
  to?: string;
}

export interface StatementLayout {
  view: StatementView;
  /** In order; none for the total. A comparison: the current side, then the one compared with. */
  columns: StatementColumn[];
  /** Each month was asked for over more than MAX_MONTH_COLUMNS months: the total is shown instead. */
  monthsCapped?: boolean;
}

export const TOTAL_LAYOUT: StatementLayout = { view: "total", columns: [] };

export interface LayoutCell {
  /** "amount" (the total, or the current side), "c:<column>", "compare", "change", "changePercent". */
  key: string;
  kind: "money" | "percent";
  value: number | null;
}

/** The change from the compared side to the current one, in percent of the compared side's size; null from nothing. */
export function changePercent(current: number, before: number): number | null {
  if (before === 0) return null;
  return Math.round(((current - before) / Math.abs(before)) * 10000) / 100;
}

/**
 * The cells one line shows under a layout, after its account. The total
 * view's own extra cells (a percent of sales, a share) are the statement's;
 * a split or a comparison shows none.
 */
export function layoutCells(
  layout: StatementLayout,
  amount: number,
  byColumn: Record<ColumnKey, number | undefined> | undefined,
  currency: string,
): LayoutCell[] {
  if (isComparisonView(layout.view)) {
    const before = byColumn?.[COMPARE_COLUMN] ?? 0;
    return [
      { key: "amount", kind: "money", value: amount },
      { key: "compare", kind: "money", value: before },
      { key: "change", kind: "money", value: quantizeToCurrency(amount - before, currency) },
      { key: "changePercent", kind: "percent", value: changePercent(amount, before) },
    ];
  }
  return [
    ...layout.columns.map((column) => ({ key: `c:${column.key}`, kind: "money" as const, value: byColumn?.[column.key] ?? 0 })),
    { key: "amount", kind: "money", value: amount },
  ];
}

export interface LayoutHead {
  key: string;
  label: string;
  kind: "money" | "percent";
}

/** What a layout's headings read, worded by the caller. */
export interface LayoutWords {
  amount: string;
  total: string;
  change: string;
  changePercent: string;
  noBranch: string;
  month: (month: string) => string;
  /** A comparison side's heading: its period, or its day. */
  side: (column: StatementColumn) => string;
}

/** The headings over `layoutCells`, in the same order. */
export function layoutHeads(layout: StatementLayout, words: LayoutWords): LayoutHead[] {
  if (isComparisonView(layout.view)) {
    const [current, compare] = layout.columns;
    return [
      { key: "amount", label: current ? words.side(current) : words.amount, kind: "money" },
      { key: "compare", label: compare ? words.side(compare) : "", kind: "money" },
      { key: "change", label: words.change, kind: "money" },
      { key: "changePercent", label: words.changePercent, kind: "percent" },
    ];
  }
  return [
    ...layout.columns.map((column) => ({
      key: `c:${column.key}`,
      label: column.kind === "month" ? words.month(column.name) : column.name || words.noBranch,
      kind: "money" as const,
    })),
    { key: "amount", label: layout.columns.length ? words.total : words.amount, kind: "money" },
  ];
}

/** A file is laid out landscape when its columns would not fit upright: a comparison, or more than three columns. */
export function wideLayout(layout: StatementLayout): boolean {
  return isComparisonView(layout.view) || layout.columns.length > 3;
}
