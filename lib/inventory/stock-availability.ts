import {
  getPurchasableQuantity,
  isProductAvailable,
  type StockPolicySource,
} from "@/lib/products/stock-policy";

/**
 * "Can this be sold at this branch, and how many?" — the question a till,
 * a catalogue badge and a transfer form ask of a stock figure. The figure is
 * the on-hand count of one `StockLevel` (a missing level is 0); the decision
 * is M1's `lib/products/stock-policy.ts`, which folds in the product's kind,
 * its Track stock switch and Allow selling below zero. No screen compares a
 * stock number itself.
 *
 * Client-safe: T1's offline catalogue calls these with the on-hand figures it
 * cached at the branch.
 */

export type { StockPolicySource };

/** The on-hand figure at one branch, or 0 when the branch holds no level yet. */
export function onHandOf(level: { onHand?: number | null } | null | undefined): number {
  const onHand = Number(level?.onHand);
  return Number.isFinite(onHand) ? onHand : 0;
}

/** True when the product may be sold at the branch whose on-hand figure is given. */
export function isAvailable(
  product: StockPolicySource | null | undefined,
  onHand: number | null | undefined,
): boolean {
  return isProductAvailable(product, onHand);
}

/**
 * Units of the product the till may still add to the cart at that branch:
 * the on-hand figure for a limited product, the till's cap for one that may
 * oversell or is not stocked at all.
 */
export function purchasableQuantity(
  product: StockPolicySource | null | undefined,
  onHand: number | null | undefined,
): number {
  return getPurchasableQuantity(product, onHand);
}
