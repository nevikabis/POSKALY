import * as z from "zod";
import { REPORT_PRESETS, resolveReportPeriod, type ReportPeriod } from "@/lib/reports/report-period";
import { optionValue, type ReportEntry } from "@/lib/reports/report-catalog";
import type { FiscalYearStart } from "@/lib/accounting/statements/statement-period";

/**
 * A report's URL, read the same way by its page and its route: the period
 * (a preset or two days), one branch, one customer or supplier, the
 * report's own options, and for the route the answer's format and language.
 * A hand-edited value falls back (G3's rule) instead of answering an error
 * page; only a malformed id is refused. Runtime-free.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");

const REPORT_FORMATS = ["json", "csv", "pdf"] as const;

export const ReportQuerySchema = z.object({
  period: z.enum(REPORT_PRESETS).optional().catch(undefined),
  from: day.optional().catch(undefined),
  to: day.optional().catch(undefined),
  asOf: day.optional().catch(undefined),
  location: recordId.optional(),
  party: recordId.optional(),
  format: z.enum(REPORT_FORMATS).default("json"),
  locale: z.string().trim().max(10).optional(),
});

export type ReportQuery = z.infer<typeof ReportQuerySchema>;

/** What a report runs on, once its URL is read. */
export interface ReportInput {
  period: ReportPeriod | null;
  /** A report read as of a past day (catalogue `asOf`); null: today. Never after today. */
  asOf: string | null;
  locationId: string | null;
  party: string | null;
  /** The report's own options (catalogue `options`), each a known value. */
  options: Record<string, string>;
  /** Rows to return at most: a screen's page, or a file's EXPORT_MAX_ROWS. The totals always cover every row. */
  limit: number;
}

export function reportInputOf(
  entry: ReportEntry,
  query: Pick<ReportQuery, "period" | "from" | "to" | "asOf" | "location" | "party">,
  raw: { get(name: string): string | null },
  clock: { today: string; fiscalYearStart: FiscalYearStart },
  limit: number,
): ReportInput {
  return {
    limit,
    period: entry.period
      ? resolveReportPeriod(query, clock.today, clock.fiscalYearStart, entry.defaultPeriod ?? "last_7_days")
      : null,
    asOf: entry.asOf && query.asOf && query.asOf < clock.today ? query.asOf : null,
    locationId: entry.location ? (query.location ?? null) : null,
    party: entry.party ? (query.party ?? null) : null,
    options: Object.fromEntries((entry.options ?? []).map((option) => [option.key, optionValue(option, raw.get(option.key))])),
  };
}

/** A page's search params as the route's `URLSearchParams` (first value of each). */
export function searchOf(search: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string") params.set(key, first);
  }
  return params;
}
