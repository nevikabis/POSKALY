import "server-only";

import { and, asc, eq, ilike, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { listCategories } from "@/lib/catalog/categories";
import { db } from "@/lib/pg/client";
import { brands, locations, products } from "@/lib/pg/schema";

/**
 * What the offer form picks from (docs/CRM_PLAN.md P38, X2-A): products by
 * name, SKU or barcode, and the business's categories, brands and branches.
 * Read behind `marketing.promotions` alone, so whoever makes offers needs no
 * product or branch permission of their own. A gift card and a combo never
 * take an offer (P40), so they are never offered.
 */

export interface PromotionProductChoice {
  id: string;
  name: string;
  sku: string | null;
}

export interface PromotionFormOptions {
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  locations: Array<{ id: string; name: string }>;
}

const likePattern = (words: string) => `%${words.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** Up to 20 products matching `search`, or those `ids` names (an offer's own, to show their names). */
export async function promotionProductChoices(query: { search?: string; ids?: string[] }): Promise<PromotionProductChoice[]> {
  const ids = (query.ids ?? []).filter((id) => /^[0-9a-f]{24}$/i.test(id)).map((id) => id.toLowerCase());
  const words = query.search?.trim().slice(0, 60);
  if (ids.length === 0 && !words) return [];
  const rows = await db
    .select({ id: products._id, name: products.name, sku: products.sku })
    .from(products)
    .where(
      ids.length > 0
        ? inArray(products._id, ids.slice(0, 500))
        : and(
            notInArray(products.kind, ["gift_card", "combo"]),
            ne(products.status, "archived"),
            or(ilike(products.name, likePattern(words!)), ilike(products.sku, likePattern(words!)), eq(products.barcode, words!)),
          ),
    )
    .orderBy(asc(sql`lower(${products.name})`))
    .limit(ids.length > 0 ? 500 : 20);
  return rows.map((row) => ({ id: row.id, name: row.name, sku: row.sku ?? null }));
}

/** The categories (with their path: "Drinks › Tea"), brands and branches an offer may name. */
export async function promotionFormOptions(): Promise<PromotionFormOptions> {
  const [categoryRows, brandRows, locationRows] = await Promise.all([
    listCategories(),
    db.select({ id: brands._id, name: brands.name }).from(brands).orderBy(asc(brands.name)).limit(1000),
    db.select({ id: locations._id, name: locations.name }).from(locations).where(eq(locations.isActive, true)).orderBy(asc(locations.name)),
  ]);
  return {
    categories: categoryRows.map((row) => ({ id: row._id, name: row.path.length > 0 ? row.path.join(" › ") : row.name })),
    brands: brandRows,
    locations: locationRows,
  };
}
