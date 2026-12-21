/**
 * How the Units screen talks about a unit's `decimals`. Client-safe: the
 * model's own limit (models/unit.model.ts) is server-side, so it is repeated
 * here and the API stays the authority.
 */

/** The most decimals a unit may keep. */
export const MAX_UNIT_DECIMALS = 6;

/** A decimals value as the API accepts it: a whole number from 0 to 6. */
export function clampDecimals(value: unknown): number {
  const decimals = Math.trunc(Number(value));
  if (!Number.isFinite(decimals)) return 0;
  return Math.min(MAX_UNIT_DECIMALS, Math.max(0, decimals));
}

/**
 * A sample quantity written with `decimals` places, the way the page's
 * language writes numbers: 1 for whole numbers, then 0.5, 0.25, 0.250 …
 */
export function decimalsExample(decimals: number, locale: string): string {
  const places = clampDecimals(decimals);
  const sample = places === 0 ? 1 : places === 1 ? 0.5 : 0.25;
  const options = { minimumFractionDigits: places, maximumFractionDigits: places };
  try {
    return new Intl.NumberFormat(locale, options).format(sample);
  } catch {
    return new Intl.NumberFormat("en", options).format(sample);
  }
}
