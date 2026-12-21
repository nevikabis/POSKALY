import { currencyPriceScale } from "@/lib/intl/money";

/**
 * Counting a drawer by its notes and coins (shift audit R2, G1): the opening
 * float and the closing cash can be counted note by note, and the count is
 * kept with the session as `openingCount` and `closing.cashCount`.
 *
 * Client-safe: the till counts offline, and the server checks the same sum.
 * Totals are added in the currency's minor units, so 0.10 × 3 is 0.30, never
 * 0.30000000000000004.
 */

/** One row of a count: so many of one note or coin. */
export interface CashCountLine {
  value: number;
  qty: number;
}

/** A count holds at most this many rows (the longest list here is 14). */
export const MAX_COUNT_LINES = 30;
/** The most of one note or coin a count may name. */
export const MAX_COUNT_QTY = 100_000;
/** The most notes and coins a business may list (Settings → POS). */
export const MAX_DENOMINATIONS = 20;

/** The notes and coins in circulation, largest first, for the currencies the till knows. */
export const BUILT_IN_DENOMINATIONS: Readonly<Record<string, readonly number[]>> = {
  BDT: [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1],
  USD: [100, 50, 20, 10, 5, 1, 0.25, 0.1, 0.05, 0.01],
  INR: [500, 200, 100, 50, 20, 10, 5, 2, 1],
  EUR: [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01],
  GBP: [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01],
  AED: [1000, 500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25],
  SAR: [500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05],
};

function scaleOf(currency: string): number {
  return 10 ** currencyPriceScale(currency);
}

/** A list cleaned up: positive values the currency can hold, each once, at most MAX_DENOMINATIONS, largest first. */
export function normalizeDenominations(values: unknown, currency: string): number[] {
  if (!Array.isArray(values)) return [];
  const scale = scaleOf(currency);
  const minor = new Set<number>();
  for (const value of values) {
    const amount = Math.round(Number(value) * scale);
    if (Number.isFinite(amount) && amount > 0) minor.add(amount);
  }
  return [...minor]
    .sort((a, b) => b - a)
    .slice(0, MAX_DENOMINATIONS)
    .map((amount) => amount / scale);
}

/** The business's own list when it set one, else the built-in one for its currency; empty when neither (the till then takes one figure). */
export function denominationsFor(currency: string, custom?: readonly number[] | null): number[] {
  const own = normalizeDenominations(custom ?? [], currency);
  if (own.length > 0) return own;
  return normalizeDenominations(BUILT_IN_DENOMINATIONS[(currency || "").trim().toUpperCase()] ?? [], currency);
}

/** Σ value × qty, added in minor units. */
export function countTotal(lines: readonly CashCountLine[], currency: string): number {
  const scale = scaleOf(currency);
  let minor = 0;
  for (const line of lines) minor += Math.round(line.value * scale) * line.qty;
  return minor / scale;
}

/**
 * A count as it is kept: rows with a quantity only, one row per value,
 * largest first. Null when nothing was counted note by note. Throws on a row
 * that cannot be a count (a negative, fractional or huge quantity, a value
 * the currency cannot hold).
 */
export function normalizeCashCount(lines: unknown, currency: string): CashCountLine[] | null {
  if (lines === undefined || lines === null) return null;
  if (!Array.isArray(lines)) throw new RangeError("A count is a list of notes and coins");
  if (lines.length > MAX_COUNT_LINES) throw new RangeError(`A count holds at most ${MAX_COUNT_LINES} notes and coins`);
  const scale = scaleOf(currency);
  const byValue = new Map<number, number>();
  for (const line of lines) {
    const value = Math.round(Number((line as CashCountLine)?.value) * scale);
    const qty = Number((line as CashCountLine)?.qty);
    if (!Number.isFinite(value) || value <= 0) throw new RangeError("A note or coin in the count has no value");
    if (!Number.isInteger(qty) || qty < 0 || qty > MAX_COUNT_QTY) throw new RangeError("Count each note or coin as a whole number");
    if (qty > 0) byValue.set(value, (byValue.get(value) ?? 0) + qty);
  }
  if (byValue.size === 0) return null;
  return [...byValue.entries()].sort((a, b) => b[0] - a[0]).map(([value, qty]) => ({ value: value / scale, qty }));
}
