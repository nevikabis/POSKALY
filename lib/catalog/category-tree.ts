import "server-only";

import { asc, inArray, ne, sql, type SQL } from "drizzle-orm";
import { executorFor, unchanged } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { categories, products } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * How deep the tree goes: a department, a category, a sub-category. Products
 * may be filed at any level. Enforced by the category service
 * (`getResultingCategoryDepth` below, called from lib/catalog/categories.ts),
 * which also counts the branch a moved category takes along.
 */
export const MAX_CATEGORY_DEPTH = 3;

/**
 * The category tree's derived facts: how deep a placement would go, every
 * category under some, and the product counts. From main-app's
 * lib/catalog/categories.ts.
 *
 * Three levels (department, category, sub-category), products filed at any
 * of them. Categories number in the hundreds at most, so one pass over all
 * of them beats walking the chain with a query per hop.
 */

/** Products a category or brand counts: everything the business still sells or prepares. */
export function countedProduct(): SQL {
  return ne(products.status, "archived");
}

/**
 * Recount the products filed directly in each category given. Not an edit of
 * the category: `updatedAt` stays the version its edit form is pinned to
 * (lib/catalog/edit-version.ts).
 */
export async function syncCategoryProductCounts(
  categoryIds: Iterable<string | null | undefined>,
  tx?: Tx | null,
): Promise<void> {
  const ids = [...new Set([...categoryIds].filter((id): id is string => Boolean(id)).map(String))];
  if (ids.length === 0) return;
  await executorFor(tx)
    .update(categories)
    .set({
      productCount: sql`(select count(*) from ${products} where ${products.categoryId} = ${categories._id} and ${countedProduct()})`,
      updatedAt: unchanged(categories.updatedAt),
    })
    .where(inArray(categories._id, ids));
}

async function loadCategoryEdges() {
  const rows = await db
    .select({ _id: categories._id, parentId: categories.parentId })
    .from(categories)
    .orderBy(asc(categories._id));

  const parentOf = new Map<string, string | null>();
  const childrenOf = new Map<string, string[]>();

  for (const row of rows) {
    const id = row._id;
    const parentId = row.parentId ?? null;
    parentOf.set(id, parentId);
    if (parentId) {
      const siblings = childrenOf.get(parentId) || [];
      siblings.push(id);
      childrenOf.set(parentId, siblings);
    }
  }

  return { parentOf, childrenOf };
}

/**
 * How deep the tree would end up if `movingId` — or a brand new leaf when it
 * is omitted — were placed under `parentId`. Moving a category takes its own
 * branch along, so the answer counts the tallest path below it too.
 */
export async function getResultingCategoryDepth(
  parentId: string | null | undefined,
  movingId?: string | null,
): Promise<number> {
  const { parentOf, childrenOf } = await loadCategoryEdges();

  let parentDepth = 0;
  let cursor = parentId ? String(parentId) : null;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    parentDepth += 1;
    cursor = parentOf.get(cursor) ?? null;
  }

  const heightOf = (id: string, visited = new Set<string>()): number => {
    if (visited.has(id)) return 1;
    visited.add(id);
    const children = childrenOf.get(id) || [];
    if (children.length === 0) return 1;
    return 1 + Math.max(...children.map((child) => heightOf(child, visited)));
  };

  const movingHeight = movingId ? heightOf(String(movingId)) : 1;
  return parentDepth + movingHeight;
}

/** Whether `candidateParentId` sits inside `categoryId`'s own branch (or is it). */
export async function isInsideBranch(categoryId: string, candidateParentId: string): Promise<boolean> {
  const { parentOf } = await loadCategoryEdges();
  let cursor: string | null = candidateParentId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === categoryId) return true;
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return false;
}

/**
 * Every category id under these ones, the given ids included. A product
 * carries exactly one category, at any level, so a filter on a department
 * must roll its branch up to show everything under it.
 */
export async function expandCategoryIdsWithDescendants(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];

  const { childrenOf } = await loadCategoryEdges();
  const collected = new Set<string>();
  const queue = ids.map(String);

  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (collected.has(id)) continue;
    collected.add(id);
    queue.push(...(childrenOf.get(id) || []));
  }

  return [...collected];
}

/** Each category's path of names from the root ("Food › Snacks › Chips"), by id. */
export async function categoryPaths(): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ _id: categories._id, name: categories.name, parentId: categories.parentId })
    .from(categories)
    .orderBy(asc(categories._id));
  const byId = new Map(rows.map((row) => [row._id, row]));
  const cache = new Map<string, string[]>();
  const pathFor = (id: string, guard = 0): string[] => {
    const cached = cache.get(id);
    if (cached) return cached;
    const row = byId.get(id);
    if (!row || guard > MAX_CATEGORY_DEPTH + 2) return [];
    const parent = row.parentId ? pathFor(row.parentId, guard + 1) : [];
    const path = [...parent, row.name];
    cache.set(id, path);
    return path;
  };
  for (const id of byId.keys()) pathFor(id);
  return cache;
}
