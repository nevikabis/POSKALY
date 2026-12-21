/**
 * Where a stock figure stands, for the badge on a row. Client-safe.
 *
 * `negative` and `out` are told apart on purpose: zero is an empty shelf,
 * below zero is units the till sold that nobody has received or counted yet.
 */
export type StockStatus = "negative" | "out" | "low" | "in";

export function stockStatusOf(onHand: number, reorderPoint: number): StockStatus {
  if (onHand < 0) return "negative";
  if (onHand === 0) return "out";
  if (onHand <= reorderPoint) return "low";
  return "in";
}

/**
 * The stock filters a list offers. Unlike the badge they may overlap: In
 * stock is anything on the shelf (Low stock among it), Out of stock is
 * nothing to sell (Below zero among it). The inventory list, the low-stock
 * list and the stock on hand report read them through these two functions,
 * so a filter means the same everywhere.
 */
export const STOCK_FILTERS = ["all", "in", "low", "out", "negative"] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];

/** The filters of a list that holds only what is at or below its reorder point. */
export const LOW_STOCK_FILTERS = ["all", "low", "out", "negative"] as const satisfies readonly StockFilter[];
export type LowStockFilter = (typeof LOW_STOCK_FILTERS)[number];

export function matchesStockFilter(filter: StockFilter, onHand: number, reorderPoint: number): boolean {
  if (filter === "in") return onHand > 0;
  if (filter === "low") return onHand > 0 && onHand <= reorderPoint;
  if (filter === "out") return onHand <= 0;
  if (filter === "negative") return onHand < 0;
  return true;
}
