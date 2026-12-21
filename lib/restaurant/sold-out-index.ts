/**
 * W5-T1: the branch's sold-out marks as the till holds them (Posmic `sold-out-index.ts`, cut to what v1.1 marks: an item as a
 * whole or one of its variants). The till refuses to add an item it knows is sold out, at the counter as on a table's order;
 * the server refuses a new online sale of one too (`createSale`), and never an offline sale already taken (D7). Pure.
 */

export interface SoldOutMark {
  productId: string;
  variantId: string | null;
  name: string;
}

export interface SoldOutIndex {
  /** The mark that covers this item: its own variant's, or the whole item's; null when it is on sale. */
  markOf(productId: string, variantId?: string | null): SoldOutMark | null;
  /** The whole item is marked (every variant): a card shows "Sold out". */
  wholeItem(productId: string): boolean;
  size: number;
}

const keyOf = (productId: string, variantId: string | null) => `${productId}:${variantId ?? ""}`;

export function soldOutIndex(marks: readonly SoldOutMark[]): SoldOutIndex {
  const byKey = new Map<string, SoldOutMark>();
  for (const mark of marks) byKey.set(keyOf(mark.productId, mark.variantId ?? null), mark);
  return {
    markOf: (productId, variantId) => byKey.get(keyOf(productId, null)) ?? (variantId ? (byKey.get(keyOf(productId, variantId)) ?? null) : null),
    wholeItem: (productId) => byKey.has(keyOf(productId, null)),
    size: byKey.size,
  };
}

/** No marks: what the till holds while the restaurant is off or nothing was read yet. */
export const NO_SOLD_OUT: SoldOutIndex = soldOutIndex([]);
