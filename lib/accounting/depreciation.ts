import { currencyPriceScale } from "@/lib/intl/money";

/**
 * Straight-line depreciation by month (lib/accounting/fixed-assets.ts): what
 * a fixed asset loses each month of its useful life. Pure and client-safe:
 * the posting rules, the asset's screen and the tests read the same schedule.
 *
 * - What is written off is the cost less what the asset will still be worth
 *   at the end (its salvage value), in equal monthly shares from the first
 *   month written off.
 * - Each share is rounded to the currency; the last month takes what the
 *   rounding left, so the shares always add up to exactly cost − salvage.
 * - A whole month each: an asset bought on the 20th loses a full month in
 *   the month it was bought (when that is the first month written off).
 * - Sold or scrapped, an asset is not written off in that month or after.
 */

export interface DepreciationRow {
  /** "2026-10". */
  month: string;
  amount: number;
  /** Written off by the end of this month. */
  accumulated: number;
  /** Cost − accumulated at the end of this month. */
  bookValue: number;
}

export interface DepreciationInput {
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  /** The first month written off, "YYYY-MM". */
  startMonth: string;
  currency: string;
}

/** "2026-10" + n months. */
export function shiftMonth(month: string, months: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mon - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

/** The whole schedule, from the first month to the last. */
export function depreciationSchedule(input: DepreciationInput): DepreciationRow[] {
  const factor = 10 ** currencyPriceScale(input.currency);
  const toUnits = (value: number) => Math.round(value * factor);
  const fromUnits = (value: number) => value / factor;
  const months = Math.max(0, Math.floor(input.usefulLifeMonths));
  const cost = toUnits(input.cost);
  const base = Math.max(0, cost - toUnits(input.salvageValue));
  if (months === 0 || base === 0) return [];
  const share = Math.floor(base / months);
  const rows: DepreciationRow[] = [];
  let accumulated = 0;
  for (let index = 0; index < months; index += 1) {
    const amount = index === months - 1 ? base - accumulated : share;
    accumulated += amount;
    rows.push({
      month: shiftMonth(input.startMonth, index),
      amount: fromUnits(amount),
      accumulated: fromUnits(accumulated),
      bookValue: fromUnits(cost - accumulated),
    });
  }
  // A share of 0 (a tiny value over a long life) posts nothing: only months that move money.
  return rows.filter((row) => row.amount !== 0);
}

/**
 * The months due by now: every month of the schedule that has ended
 * (`throughMonth` is the last month over), and, once the asset was sold or
 * scrapped, none from the month that happened.
 */
export function dueDepreciation(rows: DepreciationRow[], { throughMonth, disposedMonth }: { throughMonth: string; disposedMonth?: string | null }): DepreciationRow[] {
  return rows.filter((row) => row.month <= throughMonth && (!disposedMonth || row.month < disposedMonth));
}
