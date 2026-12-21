import "server-only";

import { addDays } from "@/lib/dates/business-time";
import { monthsBetween } from "@/lib/accounting/statements/statement-period";
import { daysInPeriod } from "@/lib/reports/report-period";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { PROFIT_COLUMNS, PROFIT_NOTES, profitCells, profitTranslate } from "@/lib/reports/profit/profit-table";
import { foldSaleFactsBy, NO_FACTS } from "@/lib/reports/sales/sale-facts";

/** Up to this many days a period is read day by day; longer, month by month. */
const DAILY_PROFIT_MAX_DAYS = 62;

/**
 * Margin over time: by business day for a period up to two months, by
 * business month beyond. Every day (or month) of the period has a row.
 */
export const profitByPeriod = defineReport({
  key: "profit-by-period",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const daily = daysInPeriod(period.from, period.to) <= DAILY_PROFIT_MAX_DAYS;
    const window = { period, timezone: clock.timezone, locationId: input.locationId };
    const bucket = daily ? "day" : "month";
    const folds = await foldSaleFactsBy(window, viewer, [bucket, "all"], clock.currency);
    const buckets = folds[bucket];
    const [all] = folds.all;
    const keys: string[] = [];
    if (daily) for (let day = period.from; day <= period.to; day = addDays(day, 1)) keys.push(day);
    else keys.push(...monthsBetween(period.from, period.to));
    const byKey = new Map(buckets.map((row) => [String(row.key), row]));
    const rows: ReportRow[] = keys.slice(0, input.limit).map((key) => {
      const cells = profitCells(byKey.get(key) ?? NO_FACTS, clock.currency);
      return { cells: { bucket: key, ...cells }, translate: profitTranslate(cells) };
    });
    const totals = all ? profitCells(all, clock.currency) : null;
    return {
      ...resultFrame("profit-by-period", input, viewer, clock),
      columns: [{ key: "bucket", label: daily ? "reports.columns.day" : "reports.columns.month", kind: daily ? "day" : "month" }, ...PROFIT_COLUMNS],
      rows,
      totals: totals ? { ...totals, margin: typeof totals.margin === "number" ? totals.margin : null } : null,
      notes: PROFIT_NOTES,
      totalRows: keys.length,
    };
  },
});
