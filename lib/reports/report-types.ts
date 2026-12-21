import type { ReportKey } from "@/lib/reports/report-catalog";
import type { ReportPeriod } from "@/lib/reports/report-period";

/**
 * What every report returns: columns, rows and the totals line, already
 * computed, with words as translation keys. The screen renders it, and the
 * CSV and PDF are laid out from the very same object (report-document.ts →
 * G3's writers), so a file can never disagree with the screen.
 *
 * Money stays a number in the business currency; a renderer formats it.
 * Runtime-free.
 */

export type ReportCellKind = "text" | "money" | "number" | "percent" | "day" | "month" | "hour" | "datetime";

export type ReportCell = string | number | null;

export interface ReportColumn {
  key: string;
  /** `reports.columns.<key>` unless the report names another key. */
  label?: string;
  kind: ReportCellKind;
}

export interface ReportRow {
  cells: Record<string, ReportCell>;
  /** A page the row opens (an item, a sale, a statement). */
  href?: string;
  /** Text cells holding a translation key (`reports.values.walkIn`) rather than a name. */
  translate?: readonly string[];
  /** Values a translated cell fills in (`reports.values.cardsSoldAtBranch` names its `{branch}`). */
  values?: Record<string, string | number>;
  /** The currency the row's money is in, when not the report's (each gift card keeps its own). */
  currency?: string;
  style?: "muted" | "warning";
  /** Pages the row offers to act on it (`reports.actions.<key>` names each); the screen only, never the files. */
  actions?: ReadonlyArray<{ key: string; href: string }>;
}

/** A sentence under the table: a translation key and its values. */
export interface ReportNote {
  key: string;
  values?: Record<string, string | number>;
}

export interface ReportResult {
  report: ReportKey;
  currency: string;
  /** Null for a report "as of now". */
  period: ReportPeriod | null;
  /** The business day the figures were read on. */
  asOf: string;
  locationId: string | null;
  /** The customer or supplier a statement reads, by name. */
  party?: { id: string; name: string } | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** The sum line (only the columns that add up). */
  totals: Record<string, ReportCell> | null;
  notes: ReportNote[];
  /** Rows there were before the cut, when the report was cut (`rows.length` shown). */
  totalRows: number;
  /** The viewer sees some branches only: the figures are theirs. */
  scoped: boolean;
}

/** Rows a screen shows at most; the files carry up to G3's EXPORT_MAX_ROWS. */
export const SCREEN_MAX_ROWS = 500;

export function columnLabelKey(column: ReportColumn): string {
  return column.label ?? `reports.columns.${column.key}`;
}

