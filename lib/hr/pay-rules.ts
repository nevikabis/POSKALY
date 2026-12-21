import { addDays } from "@/lib/dates/business-time";
import { daysBetween, isWorkDay, monthlyStandardHours } from "@/lib/hr/hr-time";
import { PAY_ITEM_CALCS, PAY_ITEM_SECTIONS, PAY_TYPES, type PayItemCalc, type PayItemSection, type PayType } from "@/lib/hr/hr-values";
import type { HrProrateBy } from "@/lib/settings/sections/hr";

/**
 * The pay structure's rules (docs/HRM_PLAN.md P23, §4.7 steps 3, 4 and 7):
 * which rate holds on a day, how a period splits where the rate changes, a
 * monthly rate paid for part of a period, the hourly value of a rate for
 * overtime, and which recurring lines hold in a period.
 *
 * Pure and client-safe: the Pay tab, the pay calculation (W2-B) and the tests
 * read rates the same way. A rate holds from its day until the next rate's;
 * nothing is paid on a day before the first rate.
 */

/** A pay rate as the rules need it (`employee_pay_rates`). */
export interface PayRateLike {
  effectiveFrom: string;
  payType: PayType;
  amount: number;
  /** One hour of overtime, multiplier included; null works it out from the rate (P15). */
  overtimeHourlyRate?: number | null;
}

/** A recurring pay line as the rules need it (`employee_pay_items`). */
export interface PayItemLike {
  section: PayItemSection;
  calc: PayItemCalc;
  value: number;
  prorate: boolean;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

/** Longest a pay line's name, a template's name and a rate's note may be (the columns). */
export const PAY_LIMITS = { itemName: 80, templateName: 80, note: 500, templateItems: 30, amount: 1_000_000_000, percent: 1000 } as const;

const byDay = <T extends { effectiveFrom: string }>(rates: readonly T[]) => [...rates].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

/** The rate that holds on `day`: the latest one from that day or before; null before the first. */
export function rateOn<T extends PayRateLike>(rates: readonly T[], day: string): T | null {
  let found: T | null = null;
  for (const rate of byDay(rates)) {
    if (rate.effectiveFrom > day) break;
    found = rate;
  }
  return found;
}

/** A run of days in a period under one rate. */
export interface RateSegment<T extends PayRateLike = PayRateLike> {
  from: string;
  to: string;
  /** Calendar days from `from` to `to`, both included. */
  days: number;
  rate: T;
}

/**
 * The days `from`–`to` split where the rate changes: one segment per rate
 * that holds in them, in order. Days before the first rate are in none.
 */
export function rateSegments<T extends PayRateLike>(rates: readonly T[], from: string, to: string): RateSegment<T>[] {
  if (to < from) return [];
  const sorted = byDay(rates);
  const segments: RateSegment<T>[] = [];
  sorted.forEach((rate, index) => {
    const next = sorted[index + 1];
    const start = rate.effectiveFrom > from ? rate.effectiveFrom : from;
    const end = next ? minDay(addDays(next.effectiveFrom, -1), to) : to;
    if (start > end) return;
    segments.push({ from: start, to: end, days: daysBetween(start, end).length, rate });
  });
  return segments;
}

const minDay = (a: string, b: string) => (a < b ? a : b);
const maxDay = (a: string, b: string) => (a > b ? a : b);

/** The days of `from`–`to` that count towards pay: every calendar day, or only the working days. */
export function countedDays(from: string, to: string, prorateBy: HrProrateBy, workDays: readonly number[]): number {
  const days = daysBetween(from, to);
  return prorateBy === "working_days" ? days.filter((day) => isWorkDay(day, workDays)).length : days.length;
}

export interface ProratedMonthly {
  /** Before rounding to the currency (the pay calculation rounds each line). */
  amount: number;
  /** The monthly segments that were paid: the rate, its days in employment, and its share. */
  parts: Array<{ from: string; to: string; rate: number; days: number; amount: number }>;
  /** The period's days the shares are of (P23: calendar days by default, or working days). */
  periodDays: number;
}

/**
 * Monthly pay for a period (§4.7 step 3): each monthly rate × its days in
 * employment ÷ the period's days, so a rate changed mid-month and a person who
 * joined or left mid-month are paid by the day. Days under an hourly or daily
 * rate are not here (they are paid by the hour or the day).
 */
export function proratedMonthly(
  rates: readonly PayRateLike[],
  period: { from: string; to: string },
  employed: { from: string; to?: string | null },
  options: { prorateBy: HrProrateBy; workDays: readonly number[] },
): ProratedMonthly {
  const periodDays = countedDays(period.from, period.to, options.prorateBy, options.workDays);
  const from = maxDay(period.from, employed.from);
  const to = employed.to ? minDay(period.to, employed.to) : period.to;
  const parts: ProratedMonthly["parts"] = [];
  if (periodDays > 0 && from <= to) {
    for (const segment of rateSegments(rates, from, to)) {
      if (segment.rate.payType !== "monthly") continue;
      const days = countedDays(segment.from, segment.to, options.prorateBy, options.workDays);
      // A whole period at one rate is the rate itself, never a sum of daily shares.
      const amount = days === periodDays ? segment.rate.amount : (segment.rate.amount * days) / periodDays;
      parts.push({ from: segment.from, to: segment.to, rate: segment.rate.amount, days, amount });
    }
  }
  return { amount: parts.reduce((sum, part) => sum + part.amount, 0), parts, periodDays };
}

/** A day's pay under a monthly rate: what one unpaid day takes off (P26), the rate ÷ the period's days. */
export function dailyOfMonthly(monthlyAmount: number, periodDays: number): number {
  return periodDays > 0 ? monthlyAmount / periodDays : 0;
}

/**
 * One ordinary hour under a rate (P15, P23): an hourly rate as it is; a
 * monthly rate ÷ a month's standard hours (weekly × 52 ÷ 12); a daily rate ÷
 * the hours of a working day (the week's hours over its working days).
 */
export function hourlyValue(rate: Pick<PayRateLike, "payType" | "amount">, options: { weeklyHours: number; workDaysPerWeek: number }): number {
  if (rate.payType === "hourly") return rate.amount;
  if (rate.payType === "monthly") {
    const hours = monthlyStandardHours(options.weeklyHours);
    return hours > 0 ? rate.amount / hours : 0;
  }
  const dayHours = options.workDaysPerWeek > 0 ? options.weeklyHours / options.workDaysPerWeek : 0;
  return dayHours > 0 ? rate.amount / dayHours : 0;
}

/** One hour of overtime (P15): the person's own figure when set, else an ordinary hour × the multiplier. */
export function overtimeHourly(rate: PayRateLike, options: { multiplier: number; weeklyHours: number; workDaysPerWeek: number }): number {
  if (rate.overtimeHourlyRate !== null && rate.overtimeHourlyRate !== undefined) return rate.overtimeHourlyRate;
  return hourlyValue(rate, options) * options.multiplier;
}

/** Whether a recurring line holds on any day of `from`–`to`. */
export function itemActiveIn(item: Pick<PayItemLike, "effectiveFrom" | "effectiveTo">, from: string, to: string): boolean {
  return item.effectiveFrom <= to && (!item.effectiveTo || item.effectiveTo >= from);
}

/** Whether a recurring line holds on `day`. */
export function itemActiveOn(item: Pick<PayItemLike, "effectiveFrom" | "effectiveTo">, day: string): boolean {
  return itemActiveIn(item, day, day);
}

/** The lines that hold in a period, in their saved order. */
export function itemsIn<T extends PayItemLike>(items: readonly T[], from: string, to: string): T[] {
  return items.filter((item) => itemActiveIn(item, from, to));
}

/** The days of `from`–`to` a line holds on (an allowance prorated over the days it held). */
export function itemDaysIn(item: Pick<PayItemLike, "effectiveFrom" | "effectiveTo">, from: string, to: string): { from: string; to: string } | null {
  const start = maxDay(item.effectiveFrom, from);
  const end = item.effectiveTo ? minDay(item.effectiveTo, to) : to;
  return start <= end ? { from: start, to: end } : null;
}

/** An earning prorates by default, a deduction or a contribution does not (§4.7 step 7). */
export function defaultProrate(section: PayItemSection): boolean {
  return section === "earning";
}

/** What is wrong with a pay line as typed, by field; empty when nothing is. */
export function payItemProblems(item: {
  section?: unknown;
  name?: unknown;
  calc?: unknown;
  value?: unknown;
  effectiveFrom?: unknown;
  effectiveTo?: unknown;
}): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!(PAY_ITEM_SECTIONS as readonly unknown[]).includes(item.section)) problems.section = "Choose earning, deduction or employer contribution";
  const name = typeof item.name === "string" ? item.name.trim() : "";
  if (!name) problems.name = "Name the line";
  else if (name.length > PAY_LIMITS.itemName) problems.name = `At most ${PAY_LIMITS.itemName} characters`;
  if (!(PAY_ITEM_CALCS as readonly unknown[]).includes(item.calc)) problems.calc = "Choose how it is worked out";
  const value = Number(item.value);
  if (!Number.isFinite(value) || value < 0) problems.value = "Enter an amount or a percent of 0 or more";
  else if (item.calc !== "fixed" && value > PAY_LIMITS.percent) problems.value = `At most ${PAY_LIMITS.percent} percent`;
  else if (value > PAY_LIMITS.amount) problems.value = "That amount is too large";
  if (typeof item.effectiveFrom !== "string" || !DAY.test(item.effectiveFrom)) problems.effectiveFrom = "Choose the first day";
  if (item.effectiveTo !== null && item.effectiveTo !== undefined && item.effectiveTo !== "") {
    if (typeof item.effectiveTo !== "string" || !DAY.test(item.effectiveTo)) problems.effectiveTo = "Choose the last day, or leave it empty";
    else if (typeof item.effectiveFrom === "string" && item.effectiveTo < item.effectiveFrom) problems.effectiveTo = "The last day is before the first";
  }
  return problems;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `value` is one of the pay types. */
export function isPayType(value: unknown): value is PayType {
  return (PAY_TYPES as readonly unknown[]).includes(value);
}

/**
 * The last day a pay run already approved paid this person through (P16): a
 * rate or a line is never changed on or before it; a new one starts after it.
 * Null when no approved run covers them.
 */
export function editableFrom(lockedThrough: string | null): string | null {
  return lockedThrough ? addDays(lockedThrough, 1) : null;
}
