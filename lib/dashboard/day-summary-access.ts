/**
 * Who sees the header's "Today's summary" button: anyone who may read the
 * sales, buying, stock or money reports. The parts inside ask for their own
 * report's key (lib/dashboard/day-summary.ts).
 */
export const DAY_SUMMARY_PERMISSIONS = ["reports.sales", "reports.purchasing", "reports.inventory", "reports.finance"];
