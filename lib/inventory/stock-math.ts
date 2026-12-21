/**
 * The arithmetic of the stock ledger, pure and client-safe: quantity
 * rounding, the moving weighted average, and the reorder point. The ledger
 * works its lines through these very functions before it writes a level, so
 * a level, its movements and these sums always agree.
 */

/** A unit may hold six decimals at most (`MAX_UNIT_DECIMALS`), so six places is exact. */
export const QUANTITY_PLACES = 6;
/** Room for float residue when a stored quantity sum is compared (0.1 + 0.2 ≠ 0.3). */
export const QUANTITY_EPSILON = 1e-9;
/** A cost keeps more places than a price so a long run of receipts does not drift. */
export const COST_PLACES = 6;

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** 0.1 + 0.2 → 0.3: floats summed over thousands of movements stay on the unit's grid. */
export function roundQuantity(value: number): number {
  return roundTo(value, QUANTITY_PLACES);
}

export function roundCost(value: number): number {
  return roundTo(value, COST_PLACES);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A cost that is known: finite and not negative. Absent is "unknown", never 0. */
export function isKnownCost(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/**
 * The level's average cost after units arrive at `unitCost` (D-E7, moving
 * weighted average):
 *
 *   (onHand × average + qty × cost) / (onHand + qty)
 *
 * - A level at or below zero holds nothing worth averaging with, so the
 *   arrival sets the average (the oversold units are written off at it).
 * - A level whose average was never known takes the arriving cost too: unknown
 *   is not 0, so it must not drag the average down.
 */
export function movingAverageCost(input: {
  onHand: number;
  avgCost?: number | null;
  qty: number;
  unitCost: number;
}): number {
  const { onHand, avgCost, qty, unitCost } = input;
  if (!(onHand > 0) || !isKnownCost(avgCost)) return roundCost(unitCost);
  return roundCost((onHand * avgCost + qty * unitCost) / (onHand + qty));
}

/** What a level is worth: units × average, 0 for a level at or below zero or without a known cost. */
export function levelValue(onHand: number, avgCost?: number | null): number {
  if (!(onHand > 0) || !isKnownCost(avgCost)) return 0;
  return onHand * avgCost;
}


/**
 * The units of an outflow that went below zero: what the shelf did not have.
 * From 2 on hand, selling 3 is 1 below; from −3, selling 2 more is 2 below;
 * an inflow, or one that stays above zero, is 0.
 */
export function unitsBelowZero(qty: number, qtyAfter: number): number {
  const before = qtyAfter - qty;
  return roundQuantity(Math.max(0, Math.max(0, -qtyAfter) - Math.max(0, -before)));
}
