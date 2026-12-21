/**
 * Taking lines off the sale, and putting them back (Counter pass 2, COUNTER-2 §4.7): "Remove from sale" takes every
 * line of a product, as the phone's RemoveProduct does, and the Undo restores the lines exactly: the same quantities,
 * notes, discounts and prices (the removed objects themselves), each at the place it had. Pure.
 */

/** A line taken off, with the place it had. */
export interface RemovedLine<T> {
  item: T;
  index: number;
}

/** The cart without the lines `shouldRemove` names, and what was taken. */
function take<T>(cart: readonly T[], shouldRemove: (line: T) => boolean): { next: T[]; removed: RemovedLine<T>[] } {
  const next: T[] = [];
  const removed: RemovedLine<T>[] = [];
  cart.forEach((line, index) => {
    if (shouldRemove(line)) removed.push({ item: line, index });
    else next.push(line);
  });
  return { next, removed };
}

/** Every line of one product (plain and variants) off the sale. */
export function removeProductLines<T extends { productId: string }>(cart: readonly T[], productId: string) {
  return take(cart, (line) => line.productId === productId);
}

/** One line off the sale, by its id. */
export function removeLineById<T extends { id: string }>(cart: readonly T[], lineId: string) {
  return take(cart, (line) => line.id === lineId);
}

/** How many units of a product the sale holds, all its lines together (the "×3" of "Remove from sale (×3)"). */
export function productUnitsInCart(cart: readonly { productId: string; quantity: number }[], productId: string): number {
  return cart.reduce((sum, line) => (line.productId === productId ? sum + line.quantity : sum), 0);
}

/** A line's quantity and the most it may hold (the line's own limit), when it has them. */
type Quantified = { quantity?: number; maxStock?: number };

/** The held line with the removed one's units added back, up to the line's own limit. */
function withUnitsBack<T extends { id: string }>(held: T, removed: T): T {
  const have = (held as Quantified).quantity;
  const back = (removed as Quantified).quantity;
  if (typeof have !== "number" || typeof back !== "number") return held;
  const limit = (held as Quantified).maxStock;
  const sum = Math.round((have + back) * 1_000_000) / 1_000_000;
  return { ...held, quantity: typeof limit === "number" ? Math.min(sum, limit) : sum };
}

/**
 * The lines back in the cart, each at its old place (clamped to the cart's length, lowest first so the places keep their
 * order). A line the cart already holds again (the cashier added the product after removing it) is not doubled: the units that
 * were taken off are added to it, up to its own limit, so the Undo never does nothing.
 */
export function restoreLines<T extends { id: string }>(cart: readonly T[], removed: readonly RemovedLine<T>[]): T[] {
  const result = [...cart];
  const at = new Map(result.map((line, position) => [line.id, position] as const));
  for (const { item, index } of [...removed].sort((a, b) => a.index - b.index)) {
    const held = at.get(item.id);
    if (held !== undefined) {
      result[held] = withUnitsBack(result[held]!, item);
      continue;
    }
    const place = Math.min(index, result.length);
    result.splice(place, 0, item);
    // The lines at or after the place moved one down.
    for (const [id, position] of at) if (position >= place) at.set(id, position + 1);
    at.set(item.id, place);
  }
  return result;
}
