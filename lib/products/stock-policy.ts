import { kindHoldsStock } from "@/lib/products/product-kinds";

/**
 * Single source of truth for "can this be sold right now, and how many?".
 *
 * Comparing a stock number directly is wrong for two kinds of product:
 *
 *   - **Services and gift cards** (`kind` other than `stock`). Nothing sits on
 *     a shelf, so the stock cache stays 0 forever and every naive `stock > 0`
 *     check reports "out of stock".
 *   - **Products with "Track stock" off.** The business has said the number
 *     is not a limit.
 *
 * A third case keeps selling past zero instead of blocking the sale:
 * **"Allow selling below zero"** (`allowNegative`) — stock still moves (and
 * may go negative, which the oversold report and a count correct), the
 * cashier is just never turned away. The back office refuses below zero
 * whatever the product says (D-E8); that rule lives in the stock ledger.
 *
 * Every till guard, list badge and stock write reads these helpers rather
 * than a stock figure, so the product form, the POS and the inventory screens
 * can never disagree. The kind is folded in here (not only normalised on
 * write) so a product whose kind changed behaves correctly at once.
 */

export type StockPolicySource = {
  kind?: string | null;
  trackStock?: boolean | null;
  allowNegative?: boolean | null;
};

/**
 * Units of a single product one sale may take when stock isn't the limit.
 * Matches main-app's register cap for an untracked line.
 */
export const UNTRACKED_PURCHASE_CAP = 100;

/** A service or a gift card: nothing on a shelf, so nothing runs out. */
export function isNonStockProduct(product: StockPolicySource | null | undefined) {
  return !kindHoldsStock(product?.kind);
}

/** False when stock carries no meaning for this product. */
export function productTracksStock(product: StockPolicySource | null | undefined) {
  if (isNonStockProduct(product)) return false;
  return product?.trackStock !== false;
}

/** True when a sale must never be blocked by the stock on hand. */
export function productAllowsOversell(product: StockPolicySource | null | undefined) {
  if (!productTracksStock(product)) return true;
  return product?.allowNegative === true;
}

/**
 * How many units the cashier may still add. `stock` is the relevant count for
 * the selection (the variant's when a variant is chosen, otherwise the
 * product's) at the branch the sale is made from.
 */
export function getPurchasableQuantity(
  product: StockPolicySource | null | undefined,
  stock: number | null | undefined,
) {
  if (productAllowsOversell(product)) return UNTRACKED_PURCHASE_CAP;
  const available = Number(stock);
  return Number.isFinite(available) ? Math.max(0, available) : 0;
}

/** "In stock" / "out of stock" decision. */
export function isProductAvailable(
  product: StockPolicySource | null | undefined,
  stock: number | null | undefined,
) {
  return getPurchasableQuantity(product, stock) > 0;
}

// The SQL form of `isProductAvailable` for a list's "in stock" filter is
// `availableStock` in lib/products/product-service.ts; it must stay in step
// with the helpers above.
//
// A combo holds no stock either, but it is not "never out of stock": how
// many can be sold is its parts' stock (lib/products/combo-availability.ts),
// which every combo screen and guard reads instead of these.
