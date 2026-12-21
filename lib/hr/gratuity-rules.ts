import type { GratuityLedgerKind } from "@/lib/hr/hr-values";
import { monthlyStandardHours } from "@/lib/hr/hr-time";
import type { PayRateLike } from "@/lib/hr/pay-rules";
import type { ServiceSpan } from "@/lib/hr/pf-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { HrGratuityPartialYear, HrGratuityUnit } from "@/lib/settings/sections/hr";

/**
 * Gratuity's rules (docs/HRM2_PLAN.md §4.9, Q20): full years of service ×
 * `perYear` × their last basic pay, a month of it or 30 days of it; a year
 * not yet full counted by `partialYear`; nothing below `minYears`.
 *
 * - `prorate`: the part year as it is (months ÷ 12, days ÷ 365);
 * - `round_half`: six months or more counts as a year, less as nothing;
 * - `ignore`: whole years only.
 *
 * The monthly provision (when switched on) is what has built up so far, the
 * minimum left out (it is owed only once they reach it, but it builds from
 * day one), less what is provided already; someone who leaves short of the
 * minimum gets the provision released.
 *
 * Pure and client-safe, as ./pf-rules.ts.
 */

export interface GratuityRule {
  unit: HrGratuityUnit;
  perYear: number;
  minYears: number;
  partialYear: HrGratuityPartialYear;
}

/** A rate as a month of basic pay: a monthly rate as it is; a daily one over a month's working days; an hourly one over a month's standard hours. */
export function monthlyBasicOf(rate: Pick<PayRateLike, "payType" | "amount"> | null, options: { weeklyHours: number; workDaysPerWeek: number }): number {
  if (!rate) return 0;
  if (rate.payType === "monthly") return rate.amount;
  if (rate.payType === "daily") return (rate.amount * options.workDaysPerWeek * 52) / 12;
  return rate.amount * monthlyStandardHours(options.weeklyHours);
}

/** The years gratuity counts, by the part-year rule. */
export function gratuityYears(span: ServiceSpan, partialYear: HrGratuityPartialYear): number {
  if (partialYear === "ignore") return span.years;
  if (partialYear === "round_half") return span.years + (span.months >= 6 ? 1 : 0);
  return span.years + span.months / 12 + span.days / 365;
}

/** What gratuity comes to; 0 short of the minimum unless `ignoreMinimum` (the provision). */
export function gratuityAmount(span: ServiceSpan, monthlyBasic: number, rule: GratuityRule, currency: string, options: { ignoreMinimum?: boolean } = {}): number {
  if (!options.ignoreMinimum && span.totalYears + 1e-9 < rule.minYears) return 0;
  const unitPay = rule.unit === "months" ? monthlyBasic : monthlyBasic / 30;
  return quantizeToCurrency(gratuityYears(span, rule.partialYear) * rule.perYear * unitPay, currency);
}

/** The provision a ledger holds: provisions and an opening balance, less payouts and releases. */
export function gratuityBalance(rows: ReadonlyArray<{ kind: GratuityLedgerKind; amount: number }>, currency: string): number {
  return quantizeToCurrency(
    rows.reduce((total, row) => total + row.amount, 0),
    currency,
  );
}

/** This period's provision: what has built up less what is provided already, never below 0. */
export function provisionDue(builtUp: number, provided: number, currency: string): number {
  return Math.max(0, quantizeToCurrency(builtUp - provided, currency));
}
