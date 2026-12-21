import "server-only";

import { inArray, sql, type SQL } from "drizzle-orm";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { products, productVariants } from "@/lib/pg/schema";

/**
 * What the inventory reports share on PostgreSQL, where MongoDB's
 * aggregations did it for them: the viewer's branches as a condition, the
 * figures a raw query hands back as text, and the item names and codes a
 * row is labelled with.
 */

/**
 * The branches a report reads, as a condition on `column` (`branchMatch`'s
 * rule, lib/reports/report-context.ts): one branch asked for and in scope →
 * that branch; asked for and out of scope → none, never another branch's
 * figures; nothing asked → the viewer's branches, or every row (`true`).
 */
export function branchWhere(scope: LocationScope, locationId: string | null | undefined, column: SQL): SQL {
  if (locationId) {
    if (!isValidId(locationId) || !canAccessLocation(scope, locationId)) return sql`false`;
    return sql`${column} = ${locationId.toLowerCase()}`;
  }
  if (scope.locationIds === null) return sql`true`;
  return inArray(column, scope.locationIds.map((id) => id.toLowerCase()));
}

/**
 * A `timestamptz` as an ISO instant (`2026-10-05T04:00:00.000Z`). A raw
 * query gets timestamps back as text in the session's own format; this one
 * every reader parses the same way.
 */
export function isoOf(value: SQL): SQL {
  return sql`to_char(${value} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** A sum or count from a raw query as a number; SQL `NULL` (nothing summed) as 0. */
export function num(value: string | number | bigint | null | undefined): number {
  return value === null || value === undefined ? 0 : parseNumeric(value);
}

/** A product's name and code, and its variants', as the rows show them. */
export interface ItemLabel {
  name: string;
  sku: string | null;
  variants: Map<string, { name: string; sku: string | null }>;
}

/** The products' names and codes, and their variants', by product id: one read per report page. */
export async function itemLabels(productIds: Iterable<unknown>): Promise<Map<string, ItemLabel>> {
  const ids = [...new Set([...productIds].filter(Boolean).map((id) => String(id).toLowerCase()))];
  const out = new Map<string, ItemLabel>();
  if (ids.length === 0) return out;
  const db = getDb();
  const [rows, variants] = await Promise.all([
    db.select({ _id: products._id, name: products.name, sku: products.sku }).from(products).where(inArray(products._id, ids)),
    db
      .select({ _id: productVariants._id, productId: productVariants.productId, name: productVariants.name, sku: productVariants.sku })
      .from(productVariants)
      .where(inArray(productVariants.productId, ids)),
  ]);
  for (const row of rows) out.set(row._id, { name: row.name, sku: row.sku, variants: new Map() });
  for (const variant of variants) out.get(variant.productId)?.variants.set(variant._id, { name: variant.name, sku: variant.sku });
  return out;
}

/** A row's item ("Shirt — M") and code (the variant's, else the product's, else ""). */
export function itemCells(labels: Map<string, ItemLabel>, productId: unknown, variantId: unknown): { item: string; sku: string } {
  const product = labels.get(String(productId));
  const variant = variantId ? product?.variants.get(String(variantId)) : undefined;
  return {
    item: [product?.name ?? "", variant?.name].filter(Boolean).join(" — "),
    sku: variant?.sku ?? product?.sku ?? "",
  };
}
