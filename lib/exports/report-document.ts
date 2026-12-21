/**
 * A report as something that leaves the building: the one shape the CSV
 * writer (csv.ts) and the PDF renderer (pdf.ts) both read.
 *
 * A screen's figures and its files must be the same figures, so a report is
 * computed once (G3's statements, R1's reports) and a presenter lays the
 * result out here: a title, what the figures cover, then sections of
 * columns and rows. Money stays a number until a renderer formats it (the
 * PDF in the viewer's locale, the CSV as a plain number a spreadsheet can
 * add up). Labels arrive translated; nothing here knows a language.
 *
 * Runtime-free: a client component may build one to preview.
 */

export type ExportCellKind = "text" | "money" | "number" | "percent" | "day";

export type ExportCell = string | number | null;

export interface ExportColumn {
  key: string;
  label: string;
  kind?: ExportCellKind;
}

export type ExportRowStyle = "heading" | "subtotal" | "total" | "note";

export interface ExportRow {
  cells: Record<string, ExportCell>;
  /** heading: a group's title; subtotal/total: a sum line; note: a sentence across the row. */
  style?: ExportRowStyle;
  /** Indentation of the section's `indentKey` column (an account under its parent). */
  depth?: number;
  /** The currency the row's money is in, when not the document's. */
  currency?: string;
}

export interface ExportSection {
  title?: string;
  columns: ExportColumn[];
  /** The column a row's `depth` indents (an account's name under its parent); default the first. */
  indentKey?: string;
  rows: ExportRow[];
  /** A sentence under the table. */
  note?: string;
}

export interface ReportDocument {
  /** "Profit and loss". */
  title: string;
  /** The business, printed above the title (never a brand). */
  business: string;
  /** What the figures cover: [{ label: "Period", value: "1 Oct 2026 – 31 Oct 2026" }, …]. */
  meta: Array<{ label: string; value: string }>;
  currency: string;
  /** BCP 47, for formatting numbers and dates in the PDF. */
  locale: string;
  direction?: "ltr" | "rtl";
  sections: ExportSection[];
  /** A line at the very end ("Generated 12 Oct 2026 14:05"). */
  footer?: string;
  /** The file name without extension ("profit-and-loss-2026-10-01-2026-10-31"). */
  filename: string;
}

/** A file name a browser and every OS accept: letters, digits, dot, dash, underscore. */
export function safeFilename(base: string): string {
  const cleaned = base
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 120);
  return cleaned || "report";
}

/** The export formats a report route answers. */
export const EXPORT_FORMATS = ["csv", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Rows a file carries at most; a longer report says so in its last row. */
export const EXPORT_MAX_ROWS = 20_000;
