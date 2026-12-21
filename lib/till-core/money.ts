/**
 * Money arithmetic, ported from Posify lib/intl/money.ts (commit 1cf5aad).
 * Formatting for display (`formatCurrency`, `currencySymbolOf`) stays with
 * the apps: it needs a locale table and Intl, and it is presentation, not a
 * decision. Everything here is a decision both the till and the server make.
 */

/**
 * Currencies with no minor unit — charged in whole units, so an amount must
 * never be multiplied by 100.
 */
export const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

/** Currencies whose smallest unit is 1/1000. */
export const THREE_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND",
]);

const normalizeCurrency = (currency: string) => (currency || "USD").trim().toUpperCase();

/** How many digits the currency's smallest unit has (0, 2 or 3). */
export function currencyMinorUnitExponent(currency: string): number {
  const normalized = normalizeCurrency(currency);
  if (ZERO_DECIMAL_CURRENCIES.has(normalized)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(normalized)) return 3;
  return 2;
}

/**
 * Decimal places a stored price may use: 0 for zero-decimal currencies,
 * otherwise 2. Three-decimal currencies are deliberately kept to 2 (a
 * gateway would round the third away and fail the amount cross-check).
 */
export function currencyPriceScale(currency: string): number {
  return currencyMinorUnitExponent(currency) === 0 ? 0 : 2;
}

/**
 * Half-up rounding that survives binary floating point: 1.005 is stored as
 * 1.00499999…, so the product is trimmed to the 15 significant digits a
 * double reliably carries before rounding. Ties go toward +∞ (Math.round),
 * so −1.005 rounds to −1.00.
 */
export function roundHalfUp(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(Number((value * factor).toPrecision(15))) / factor;
}

/** Round to what the currency can hold. Non-finite input is 0. */
export function quantizeToCurrency(amount: number, currency: string): number {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 0;
  return roundHalfUp(value, currencyPriceScale(currency));
}

/** Plain two-place half-up rounding, float-safe. */
export function roundMoney(value: number): number {
  return roundHalfUp(value, 2);
}

/**
 * Split `amount` across `weights` in amounts the currency can hold; the
 * rounding remainder goes to the biggest share (the first of equals) so the
 * parts always add back to the whole. Nothing to weight by gives it all to
 * the first share.
 */
export function allocateMoney(amount: number, weights: readonly number[], currency: string): number[] {
  const totalWeight = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
  if (weights.length === 0) return [];
  if (totalWeight <= 0) {
    return weights.map((_, index) => (index === 0 ? amount : 0));
  }
  const shares = weights.map((weight) => quantizeToCurrency((amount * Math.max(0, weight)) / totalWeight, currency));
  const assigned = shares.reduce((sum, share) => sum + share, 0);
  const remainder = quantizeToCurrency(amount - assigned, currency);
  if (remainder !== 0) {
    let absorber = 0;
    for (let index = 1; index < weights.length; index += 1) {
      if (Math.max(0, weights[index]!) > Math.max(0, weights[absorber]!)) absorber = index;
    }
    shares[absorber] = quantizeToCurrency(shares[absorber]! + remainder, currency);
  }
  return shares;
}

/** A unit may hold six decimals at most, so quantities are kept to six places. */
export const QUANTITY_PLACES = 6;

/** 0.1 + 0.2 → 0.3: quantities stay on the six-place grid (Posify lib/inventory/stock-math.ts). */
export function roundQuantity(value: number): number {
  const factor = 10 ** QUANTITY_PLACES;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}
