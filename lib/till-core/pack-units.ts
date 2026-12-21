import { quantizeToCurrency } from "./money";

/**
 * CG-37 (D-490): selling a product's pack (a carton of 24 pieces), the rule every till and the server share
 * (spec/vectors/sale-math/pack-price.json; the Android till ports it).
 *
 * - One pack's price is its own when the pack has one; else the item's price for the customer at the branch (the
 *   branch's price, the customer group's, as the item's own price is worked out) × the factor, at the currency's
 *   places. Its modifier options' changes go on top of that, per pack.
 * - The sale line keeps the base unit: its quantity is the packs × factor and its unit price the pack's price ÷
 *   factor, both at six places. The totals are worked out on those, by the till and the server alike, so stock,
 *   fixed taxes per unit, returns and reports read the base unit.
 */

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** One pack's price: its own, else `basePrice × factor` at the currency's places. */
export function packUnitPrice(basePrice: number, factor: number, ownPrice: number | null | undefined, currency: string): number {
  if (ownPrice !== null && ownPrice !== undefined && Number.isFinite(Number(ownPrice))) return quantizeToCurrency(Number(ownPrice), currency);
  return quantizeToCurrency((Number(basePrice) || 0) * (Number(factor) || 0), currency);
}

/** So many packs in base units: `packs × factor`, six places. */
export function packBaseQty(packQty: number, factor: number): number {
  return round6((Number(packQty) || 0) * (Number(factor) || 0));
}

/** A per-pack amount (a price, a cost) per base unit: `amount ÷ factor`, six places. */
export function perBaseUnit(amount: number, factor: number): number {
  const by = Number(factor) || 0;
  return by > 0 ? round6((Number(amount) || 0) / by) : 0;
}

/** A base quantity read in packs: `base ÷ factor`, six places. */
export function packQtyOf(baseQty: number, factor: number): number {
  return perBaseUnit(baseQty, factor);
}

/** How many whole packs a shelf of base units fills (never below 0). */
export function wholePacks(baseQty: number, factor: number): number {
  const by = Number(factor) || 0;
  if (!(by > 0)) return 0;
  return Math.max(0, Math.floor(round6((Number(baseQty) || 0) / by) + 1e-9));
}

/** A pack line as the sale's arithmetic and the server see it: base quantity and per-base price. */
export function packSaleLine(packQty: number, packPrice: number, factor: number): { quantity: number; price: number } {
  return { quantity: packBaseQty(packQty, factor), price: perBaseUnit(packPrice, factor) };
}
