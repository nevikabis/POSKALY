/**
 * How deep the category tree goes: a department, a category, a sub-category.
 * Mirrors MAX_CATEGORY_DEPTH in lib/catalog/category-tree.ts, which the client
 * cannot import (it loads the database). The API enforces the same rule.
 */
export const MAX_CATEGORY_DEPTH = 3;

interface TreeNode {
  _id: string;
  parentId: string | null;
}

export interface ParentOptions<T extends TreeNode> {
  /** Every category the one being edited may sit under (itself and its branch left out). */
  options: T[];
  /** Options that would push the moved branch past the last level: shown, not pickable. */
  blocked: Set<string>;
  /** Levels the moved branch spans: 1 for a new or childless category. */
  movingHeight: number;
  /** Level of a category (1 for a department). */
  depthOf: (id: string) => number;
}

/**
 * Which categories may hold `categoryId` (or a new category, without one).
 *
 * Two things rule an option out: it is inside the branch being moved (that
 * would fold the tree into itself), so it is left out; or it sits so deep that
 * the branch would land past the last level, so it is blocked.
 */
export function getParentOptions<T extends TreeNode>(
  categories: readonly T[],
  categoryId?: string | null,
  maxDepth: number = MAX_CATEGORY_DEPTH,
): ParentOptions<T> {
  const parentOf = new Map<string, string | null>();
  const childrenOf = new Map<string, string[]>();
  for (const category of categories) {
    const parentId = category.parentId ? String(category.parentId) : null;
    parentOf.set(category._id, parentId);
    if (parentId) childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), category._id]);
  }

  const depthOf = (id: string) => {
    let depth = 0;
    let cursor: string | null = id;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor) && parentOf.has(cursor)) {
      seen.add(cursor);
      depth += 1;
      cursor = parentOf.get(cursor) ?? null;
    }
    return depth;
  };

  const heightOf = (id: string, seen: Set<string> = new Set()): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const children = childrenOf.get(id) ?? [];
    if (children.length === 0) return 1;
    return 1 + Math.max(...children.map((child) => heightOf(child, seen)));
  };

  const insideBranch = new Set<string>();
  if (categoryId) {
    const queue = [categoryId];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      if (insideBranch.has(id)) continue;
      insideBranch.add(id);
      queue.push(...(childrenOf.get(id) ?? []));
    }
  }

  const movingHeight = categoryId && parentOf.has(categoryId) ? heightOf(categoryId) : 1;
  const options = categories.filter((category) => !insideBranch.has(category._id));
  const blocked = new Set<string>();
  for (const category of options) {
    if (depthOf(category._id) + movingHeight > maxDepth) blocked.add(category._id);
  }

  return { options, blocked, movingHeight, depthOf };
}
