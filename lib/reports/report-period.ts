import { addDays, isDay } from "@/lib/dates/business-time";
import {
  DEFAULT_FISCAL_YEAR_START,
  presetPeriod,
  type FiscalYearStart,
} from "@/lib/accounting/statements/statement-period";

/**
 * The periods a report reads (PLAN §4.8), as business days.
 *
 * "Today" is the business timezone's day (`settings.general.timezone`), never
 * the server's or UTC's: a sale rung up at 00:30 in Dhaka on the 1st is the
 * 1st's. A period is a pair of those days, inclusive; the server turns it
 * into instants with the same timezone (`dayStart`), so every report and the
 * dashboard cut a day at the same midnight.
 *
 * The presets are the day-sized ones a shop asks for (today, yesterday, the
 * last 7 and 30 days, rolling and ending today) plus G3's month, quarter and
 * year presets, which count quarters and years from the fiscal year start.
 * A pasted URL with an odd period reads as the report's default, never as an
 * error page (G3's rule).
 *
 * Runtime-free: the picker, the pages and the routes resolve one URL to the
 * same days.
 */

export const DAY_PRESETS = ["today", "yesterday", "last_7_days", "last_30_days"] as const;

export const REPORT_PRESETS = [
  ...DAY_PRESETS,
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
] as const;

export type ReportPreset = (typeof REPORT_PRESETS)[number];
export type ReportPeriodKey = ReportPreset | "custom";

export interface ReportPeriod {
  key: ReportPeriodKey;
  /** First business day, inclusive. */
  from: string;
  /** Last business day, inclusive. */
  to: string;
}

/** The longest period a report reads (a little over two years); a longer pick is cut at its end. */
export const MAX_REPORT_DAYS = 800;

export function isReportPreset(value: unknown): value is ReportPreset {
  return typeof value === "string" && (REPORT_PRESETS as readonly string[]).includes(value);
}

/** A named period resolved against today (a business day). */
export function reportPresetPeriod(
  key: ReportPreset,
  today: string,
  start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START,
): ReportPeriod {
  switch (key) {
    case "today":
      return { key, from: today, to: today };
    case "yesterday": {
      const day = addDays(today, -1);
      return { key, from: day, to: day };
    }
    case "last_7_days":
      return { key, from: addDays(today, -6), to: today };
    case "last_30_days":
      return { key, from: addDays(today, -29), to: today };
    default:
      return presetPeriod(key, today, start);
  }
}

/** Whole days from `from` to `to`, both counted. */
export function daysInPeriod(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty!, tm! - 1, td!) - Date.UTC(fy!, fm! - 1, fd!)) / 86_400_000) + 1;
}

/**
 * The period a report's URL asks for: two picked days in order win (cut to
 * `MAX_REPORT_DAYS` ending on the later day), then a named preset, then the
 * report's default.
 */
export function resolveReportPeriod(
  search: { period?: string | null; from?: string | null; to?: string | null },
  today: string,
  start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START,
  fallback: ReportPreset = "last_7_days",
): ReportPeriod {
  const from = search.from ?? "";
  const to = search.to ?? "";
  if (isDay(from) && isDay(to) && from <= to) {
    const earliest = addDays(to, -(MAX_REPORT_DAYS - 1));
    return { key: "custom", from: from < earliest ? earliest : from, to };
  }
  const key = isReportPreset(search.period) ? search.period : fallback;
  return reportPresetPeriod(key, today, start);
}

/** The URL parameters that name a period, the way the picker writes them. */
export function periodParams(period: ReportPeriod): Record<string, string> {
  return period.key === "custom" ? { from: period.from, to: period.to } : { period: period.key };
}
