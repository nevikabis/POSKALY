import { formatMonth } from "@/lib/exports/report-html";
import type { ReportCell, ReportColumn, ReportRow } from "@/lib/reports/report-types";
import type { ReportTranslate } from "@/lib/reports/report-text";

/**
 * A report cell as words, the same on the screen and in the files: a
 * translation key turned into the reader's language, a month named, an
 * hour written "09:00", an instant in the business timezone. Money, numbers,
 * percents and days are left for the renderer that formats them (the
 * screen's currency formatter, G3's CSV and PDF writers).
 *
 * Runtime-free.
 */

export interface CellContext {
  locale: string;
  timezone: string;
  t: ReportTranslate;
}

function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export function formatInstant(iso: string, locale: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/** Text cells in words; numeric and day cells unchanged. */
export function wordsOf(column: ReportColumn, row: Pick<ReportRow, "translate" | "values">, value: ReportCell, ctx: CellContext): ReportCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && row.translate?.includes(column.key)) return ctx.t(value, row.values);
  if (column.kind === "month" && typeof value === "string") return formatMonth(value, ctx.locale);
  if (column.kind === "hour" && typeof value === "number") return formatHour(value);
  if (column.kind === "datetime" && typeof value === "string") return formatInstant(value, ctx.locale, ctx.timezone);
  return value;
}

