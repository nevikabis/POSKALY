import { inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productSpecs, products, specFields } from "@/lib/pg/schema";
import { activeSpecFields, specificationsOn } from "../specifications/spec-fields";
import { specCompact, specNumberWithUnit, specWordsOf } from "./spec-templates";

/**
 * BT A shared (D-774; 00-shared F2): a product found by its specification's values, any type's.
 *
 * - `specMatches`: the till's online search and the back office's product list search meet a filterable value typed as it
 *   is written, without its spaces, dashes and slashes ("10w40" finds 10W-40, "195/65r15" the tyre size, "ss304" a grade),
 *   or a number with its unit ("8gb", "70 ah", "6.5in"). Null when the search can match no value (one letter).
 * - `withSpecs`: the till's catalogue carries each product's spec words (`POSProduct.spec.words`), so the offline snapshot
 *   finds the same (offline-catalog.ts, `specWordsMatch`).
 *
 * Both only while Settings → Inventory "Specifications" is on; a field the shop marked not filterable is never matched.
 */

export async function specSearchOn(): Promise<boolean> {
  return specificationsOn();
}

export function specMatches(productId: SQL | typeof products._id, search: string): SQL | null {
  const compact = specCompact(search);
  const withUnit = specNumberWithUnit(search);
  const parts: SQL[] = [];
  if (compact.length >= 2) {
    parts.push(sql`(${specFields.kind} in ('text', 'choice') and regexp_replace(lower(v.value), '[^a-z0-9.]+', '', 'g') like ${`%${compact}%`})`);
  }
  if (withUnit) {
    parts.push(
      sql`(${specFields.kind} = 'number' and lower(coalesce(${specFields.unit}, '')) = ${withUnit.unit} and v.value ~ '^[0-9]+(\\.[0-9]+)?$' and v.value::numeric = ${withUnit.value})`,
    );
  }
  if (parts.length === 0) return null;
  return sql`exists (select 1 from ${productSpecs} cross join lateral jsonb_each_text(${productSpecs.values}) as v(key, value) join ${specFields} on ${specFields.key} = v.key and ${specFields.status} = 'active' and ${specFields.filterable} where ${productSpecs.productId} = ${productId} and (${sql.join(parts, sql` or `)}))`;
}

/** The search's spec condition when the switch is on and the search can match a value; otherwise none (spread it). */
export async function specSearchConditions(productId: SQL | typeof products._id, search: string): Promise<SQL[]> {
  if (!search.trim()) return [];
  const condition = specMatches(productId, search);
  if (!condition) return [];
  return (await specSearchOn()) ? [condition] : [];
}

/** The till's catalogue with each product's spec words (offline search); unchanged while the switch is off. */
export async function withSpecs<T extends { _id: string; spec?: { words: string[] } }>(list: T[]): Promise<T[]> {
  if (list.length === 0) return list;
  const rows = await db
    .select({ productId: productSpecs.productId, values: productSpecs.values })
    .from(productSpecs)
    .where(inArray(productSpecs.productId, list.map((product) => product._id)));
  // The switch is read only when some product has a specification (no settings read for a shop that keeps none).
  if (rows.length === 0 || !(await specSearchOn())) return list;
  const fields = await activeSpecFields();
  const byProduct = new Map(rows.map((row) => [String(row.productId), specWordsOf(fields, (row.values ?? {}) as Record<string, unknown>)]));
  return list.map((product) => {
    const words = byProduct.get(product._id);
    return words && words.length ? { ...product, spec: { words } } : product;
  });
}
