import "server-only";

import { defineReport, NoParams } from "@/lib/reports/report-module";
import { salesTable } from "@/lib/reports/sales/sales-table";

/**
 * Sales by day, by month and by hour of the day, in the business timezone.
 * A day, month or hour with no sale shows as a row of zeros, so the chart
 * above the table has no gaps. Three reports, one shape: kept in one module
 * because they differ only in the bucket.
 */

export const salesByDay = defineReport({
  key: "sales-by-day",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      { key: "sales-by-day", group: "day", labelColumns: [{ key: "day", kind: "day" }], label: async () => (row) => ({ cells: { day: row.key } }) },
      input,
      viewer,
      clock,
    ),
});

export const salesByMonth = defineReport({
  key: "sales-by-month",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      { key: "sales-by-month", group: "month", labelColumns: [{ key: "month", kind: "month" }], label: async () => (row) => ({ cells: { month: row.key } }) },
      input,
      viewer,
      clock,
    ),
});

export const salesByHour = defineReport({
  key: "sales-by-hour",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-hour",
        group: "hour",
        labelColumns: [{ key: "hour", kind: "hour" }],
        label: async () => (row) => ({ cells: { hour: row.key } }),
        notes: [{ key: "reports.notes.hours", values: { timezone: clock.timezone } }],
      },
      input,
      viewer,
      clock,
    ),
});
