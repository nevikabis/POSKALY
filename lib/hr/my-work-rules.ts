import { addDays } from "@/lib/dates/business-time";
import { weekStart } from "@/lib/hr/hr-time";
import type { PayFrequency, WeekDay } from "@/lib/hr/hr-values";

/**
 * My work's periods (docs/HRM_PLAN.md P24, P32): the pay period a day falls
 * in, for the Hours tab's "this period" and "last period".
 *
 * - Monthly: from Settings → HR's start day (1–28) to the day before it in
 *   the next month.
 * - Weekly and every two weeks: counted from Settings → HR's first period
 *   start; without one, weeks start on "Week starts on" and two-week periods
 *   are counted from a fixed Monday (1 Jan 2024), so they do not move.
 *
 * Pure and client-safe. W2-B's pay runs count the same periods; M2 may move
 * both onto one helper.
 */

export interface PayPeriodRule {
  monthlyPeriodStartDay: number;
  weeklyPeriodStart: string | null;
  weekStartsOn: WeekDay;
}

/** The fixed start two-week periods count from when Settings → HR names none. */
const BIWEEKLY_ANCHOR = "2024-01-01";

function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

function monthStart(year: number, month: number, day: number): string {
  // `month` may run past 12 or below 1: Date.UTC carries it into the year.
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toISOString().slice(0, 10);
}

/** The pay period `day` falls in, both ends included. */
export function payPeriodOf(day: string, frequency: PayFrequency, rule: PayPeriodRule): { from: string; to: string } {
  if (frequency === "monthly") {
    const startDay = Math.min(28, Math.max(1, Math.trunc(rule.monthlyPeriodStartDay) || 1));
    const [year, month, date] = day.split("-").map(Number) as [number, number, number];
    const from = date >= startDay ? monthStart(year, month, startDay) : monthStart(year, month - 1, startDay);
    const [fromYear, fromMonth] = from.split("-").map(Number) as [number, number];
    return { from, to: addDays(monthStart(fromYear, fromMonth + 1, startDay), -1) };
  }
  const length = frequency === "weekly" ? 7 : 14;
  const anchor = rule.weeklyPeriodStart ?? (frequency === "weekly" ? weekStart(day, rule.weekStartsOn) : BIWEEKLY_ANCHOR);
  const periods = Math.floor((dayNumber(day) - dayNumber(anchor)) / length);
  const from = addDays(anchor, periods * length);
  return { from, to: addDays(from, length - 1) };
}

/** The pay period before the one `day` falls in. */
export function previousPayPeriod(day: string, frequency: PayFrequency, rule: PayPeriodRule): { from: string; to: string } {
  return payPeriodOf(addDays(payPeriodOf(day, frequency, rule).from, -1), frequency, rule);
}
