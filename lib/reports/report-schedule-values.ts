/**
 * The values a scheduled report's columns take (docs/CRM_PLAN.md P49): which
 * period it covers, how often it goes, in which file. The schema's CHECK
 * constraints are built from these lists (lib/pg/schema/identity.ts), and the
 * dialog and the cron read the same ones.
 *
 * Client-safe and import-free.
 */

/** The period each run reports on, ending before the run's day. */
export const REPORT_SCHEDULE_PERIODS = ["yesterday", "last_week", "last_month"] as const;
export type ReportSchedulePeriod = (typeof REPORT_SCHEDULE_PERIODS)[number];

export const REPORT_SCHEDULE_FORMATS = ["pdf", "csv"] as const;
export type ReportScheduleFormat = (typeof REPORT_SCHEDULE_FORMATS)[number];

/** How often it goes, at the schedule's `hour`: every day, on a weekday (0 = Sunday), or on a day of the month. */
export type ReportScheduleFrequency = { every: "day" } | { every: "week"; weekday: number } | { every: "month"; day: number };
