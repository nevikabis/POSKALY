import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * Aging (PLAN §4.7): what is owed, by how long it has been owed. Pure and
 * client-safe; the AR and AP readers feed it open documents and render its
 * buckets.
 *
 * Both sides age from the due day (Money review, C2 item 2): receivables
 * from the sale's day plus the customer's payment terms, payables from the
 * bill's due date (the supplier's terms). `current` is not due yet, then
 * days past due (1–30, 31–60, 61–90, over 90).
 */

export const AGING_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "over_90"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export type AgingAmounts = Record<AgingBucket, number> & { total: number };

/** Whole days from one business day to another ("2026-10-01" → "2026-10-12" = 11). */
export function daysBetween(fromDay: string, toDay: string): number {
  const from = Date.UTC(Number(fromDay.slice(0, 4)), Number(fromDay.slice(5, 7)) - 1, Number(fromDay.slice(8, 10)));
  const to = Date.UTC(Number(toDay.slice(0, 4)), Number(toDay.slice(5, 7)) - 1, Number(toDay.slice(8, 10)));
  return Math.round((to - from) / 86_400_000);
}

/**
 * The bucket of a document `days` past its reference day. With `fromDue`
 * (both agings), 0 or less is not due yet; otherwise up to 30 days old is
 * current — the old "by the age of the sale" reading, no longer used by the
 * agings (kept for its callers' signature).
 */
export function agingBucket(days: number, { fromDue }: { fromDue: boolean }): AgingBucket {
  if (fromDue) {
    if (days <= 0) return "current";
    if (days <= 30) return "d1_30";
  } else if (days <= 30) {
    return "current";
  }
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "over_90";
}

export function emptyAging(): AgingAmounts {
  return { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, total: 0 };
}

/** Adds an amount to a bucket (and the total), rounded to the currency. */
export function addToAging(row: AgingAmounts, bucket: AgingBucket, amount: number, currency: string): void {
  row[bucket] = quantizeToCurrency(row[bucket] + amount, currency);
  row.total = quantizeToCurrency(row.total + amount, currency);
}

/** The sum of several rows' buckets. */
export function sumAging(rows: readonly AgingAmounts[], currency: string): AgingAmounts {
  const out = emptyAging();
  for (const row of rows) {
    for (const bucket of AGING_BUCKETS) addToAging(out, bucket, row[bucket], currency);
  }
  return out;
}

/** A statement's rows with their running balance, from an opening balance. */
export function withRunningBalance<T extends { debit: number; credit: number }>(
  rows: readonly T[],
  opening: number,
  currency: string,
): Array<T & { balance: number }> {
  let balance = opening;
  return rows.map((row) => {
    balance = quantizeToCurrency(balance + row.debit - row.credit, currency);
    return { ...row, balance };
  });
}
