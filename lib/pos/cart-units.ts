import type { POSCartItem } from "@/lib/pos/pos-types";

/**
 * The units a cart line stands for in the item's own unit: a line sold in a pack (posmic CG-37, D-490) counts its packs times
 * the pack's size (a Dozen of plates is 12 units, not 1), any other line its quantity (a weight's 0.756 kg is 0.756). The
 * cart's "N items · M units".
 */
export function unitsOfLine(item: Pick<POSCartItem, "quantity" | "pack">): number {
  const size = item.pack && item.pack.factor > 0 ? item.pack.factor : 1;
  return item.quantity * size;
}

/** The units in the whole cart, rounded to the thousandth the till shows quantities to. */
export function unitsInCart(cart: ReadonlyArray<Pick<POSCartItem, "quantity" | "pack">>): number {
  return Math.round(cart.reduce((sum, item) => sum + unitsOfLine(item), 0) * 1000) / 1000;
}
