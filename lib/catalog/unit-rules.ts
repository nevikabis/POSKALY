/**
 * What a unit of measure allows a quantity to look like. `decimals` decides
 * it at the till and on a purchase line: 0 means whole numbers only (pieces,
 * boxes), 3 lets a scale sell 0.250 kg. Product screens attach a unit to
 * every product; the POS validates quantities with `isValidQuantity`.
 *
 * Runtime-free, so client bundles can import it.
 */

/** The most places after the decimal point a quantity may carry (`qty()` columns hold six, lib/pg/columns.ts). */
export const MAX_UNIT_DECIMALS = 6;

/** The units a fresh business starts with; the seed and the installer create them. */
export const DEFAULT_UNITS: ReadonlyArray<{ name: string; symbol: string; decimals: number }> = [
  { name: "Piece", symbol: "pc", decimals: 0 },
  { name: "Box", symbol: "box", decimals: 0 },
  { name: "Pack", symbol: "pack", decimals: 0 },
  { name: "Dozen", symbol: "dz", decimals: 0 },
  { name: "Kilogram", symbol: "kg", decimals: 3 },
  { name: "Gram", symbol: "g", decimals: 0 },
  { name: "Litre", symbol: "L", decimals: 3 },
  { name: "Millilitre", symbol: "ml", decimals: 0 },
  { name: "Metre", symbol: "m", decimals: 2 },
];

/** The smallest quantity a unit can express: 1, 0.1, 0.01 … */
export function quantityStep(decimals: number): number {
  return 1 / 10 ** clampDecimals(decimals);
}

/**
 * Whether a quantity fits the unit: positive, finite, and no more places
 * after the point than the unit allows. Compared on the rounded value so
 * 0.1 + 0.2 still counts as one decimal place.
 */
export function isValidQuantity(quantity: unknown, decimals: number): quantity is number {
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity <= 0) {
    return false;
  }
  const places = clampDecimals(decimals);
  const scaled = quantity * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

function clampDecimals(decimals: number): number {
  if (!Number.isFinite(decimals)) return 0;
  return Math.min(MAX_UNIT_DECIMALS, Math.max(0, Math.trunc(decimals)));
}
