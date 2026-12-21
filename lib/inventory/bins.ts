/**
 * Bin locations: where an item sits inside a branch (an aisle, a shelf, a
 * bin: "A-03", "Back store / Shelf 2"). One per item per branch, kept on its
 * stock level beside the branch's own reorder point; the inventory list sorts
 * by it and a count sheet walks the shelves in its order.
 *
 * Client-safe: the form trims what the server stores.
 */

export const MAX_BIN_LENGTH = 40;

/** The bin as stored: trimmed, inner runs of spaces made one; null for none. */
export function normalizeBin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const bin = value.trim().replace(/\s+/g, " ").slice(0, MAX_BIN_LENGTH);
  return bin.length > 0 ? bin : null;
}

/**
 * The order a count sheet walks: items with a bin first, by bin (A-2 before
 * A-10), then the rest in the order they were added.
 */
export function compareBins(a: string | null | undefined, b: string | null | undefined): number {
  if (a && b) return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  if (a) return -1;
  if (b) return 1;
  return 0;
}
