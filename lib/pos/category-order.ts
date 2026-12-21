import type { POSCategory } from "@/lib/pos/pos-types";

/**
 * The till's categories with the most used first (after All and Favourites,
 * which the strip draws itself): `use` is how often each category's products
 * were sold, by category id. A category counts its subcategories' sales too,
 * so a department ranks by everything under it. Ties, and categories nothing
 * was sold from, keep the order given (Products → Categories). Client-safe.
 */
export function orderCategoriesByUse(categories: POSCategory[], use: ReadonlyArray<readonly [string, number]>): POSCategory[] {
  if (use.length === 0) return categories;
  const parentOf = new Map(categories.map((category) => [category._id, category.parentId]));
  const score = new Map<string, number>();
  for (const [categoryId, count] of use) {
    if (!(count > 0)) continue;
    const seen = new Set<string>();
    for (let at: string | null | undefined = categoryId; at && !seen.has(at); at = parentOf.get(at)) {
      seen.add(at);
      score.set(at, (score.get(at) ?? 0) + count);
    }
  }
  return categories
    .map((category, index) => ({ category, index, score: score.get(category._id) ?? 0 }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.category);
}
