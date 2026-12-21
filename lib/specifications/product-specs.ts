import { and, asc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { brands, deviceModels, locations, modelProducts, products, productSpecs, stockLevels, type SpecValueJson } from "@/lib/pg/schema";
import { NotFoundError, ValidationError } from "../api/errors";
import { escapeLike } from "../catalog/db-helpers";
import { isValidId, newId } from "../ids";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { activeSpecFields, assertSpecificationsOn, type SpecFieldView } from "./spec-fields";
import { isCalendarDay, specValuesProblems, type SpecValue } from "./spec-rules";

/**
 * BT T2 Electronics (D-770): a product's specification (one row per product, its values by field key, saved whole from the
 * product page's Specifications card), the finder (Products → Find and compare: the catalogue filtered by brand, model,
 * release days and any field's values, with the price and the stock at a branch) and the comparison of two to four
 * products side by side. A shared feature (Settings → Inventory "Specifications"); reads always answer, a save while it is
 * off is refused.
 */

export const SPEC_FIND_LIMIT = 100;
export const COMPARE_MAX = 4;

export interface ProductSpecView {
  productId: string;
  productName: string;
  values: Record<string, SpecValue>;
  updatedAt: string | null;
}

async function productOf(productId: string) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await db.select({ id: products._id, name: products.name }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  return product;
}

export async function readProductSpec(productId: string): Promise<ProductSpecView> {
  const product = await productOf(productId);
  const [row] = await db.select().from(productSpecs).where(eq(productSpecs.productId, product.id)).limit(1);
  return { productId: product.id, productName: product.name, values: (row?.values ?? {}) as Record<string, SpecValue>, updatedAt: row ? row.updatedAt.toISOString() : null };
}

/** Saves a product's values whole for the active fields; an archived field's value it held is kept. */
export async function saveProductSpec(productId: string, input: { values: Record<string, unknown> }): Promise<ProductSpecView> {
  await assertSpecificationsOn();
  const product = await productOf(productId);
  const fields = await activeSpecFields();
  const { values, errors } = specValuesProblems(fields, input.values ?? {});
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const [row] = await db.select({ values: productSpecs.values }).from(productSpecs).where(eq(productSpecs.productId, product.id)).limit(1);
  const active = new Set(fields.map((each) => each.key));
  const kept = Object.fromEntries(Object.entries(row?.values ?? {}).filter(([key]) => !active.has(key)));
  const stored: Record<string, SpecValueJson> = { ...kept, ...values };
  const now = new Date();
  await db
    .insert(productSpecs)
    .values({ _id: newId(), productId: product.id, values: stored, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [productSpecs.productId], set: { values: stored, updatedAt: now } });
  return readProductSpec(product.id);
}

/** One field's condition: a number's range, a choice's entries, yes or no, a word it contains. */
export interface SpecFilter {
  key: string;
  min?: number | null;
  max?: number | null;
  anyOf?: string[] | null;
  is?: boolean | null;
  contains?: string | null;
}

export interface SpecFindQuery {
  q?: string | null;
  brandId?: string | null;
  modelId?: string | null;
  releasedFrom?: string | null;
  releasedTo?: string | null;
  filters?: SpecFilter[];
  /** The branch whose stock is shown (and, with `inStock`, required). */
  locationId?: string | null;
  inStock?: boolean;
  limit?: number;
}

export interface SpecProductRow {
  productId: string;
  name: string;
  sku: string | null;
  price: number;
  brand: { id: string; name: string } | null;
  model: { id: string; name: string; code: string | null; releasedOn: string | null } | null;
  values: Record<string, SpecValue>;
  /** Available (on hand less reserved) at the asked branch; null when none was asked. */
  stockHere: number | null;
}

/** The conditions of the asked filters, or every problem by field (pure but for the fields given). */
export function specFilterConditions(fields: readonly SpecFieldView[], filters: readonly SpecFilter[]): { conditions: SQL[]; errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const conditions: SQL[] = [];
  const byKey = new Map(fields.map((each) => [each.key, each]));
  for (const filter of filters) {
    const own = byKey.get(filter.key);
    if (!own) {
      (errors[filter.key] ??= []).push("Unknown specification field");
      continue;
    }
    // BT A shared (D-774): a field the shop keeps out of the finder.
    if (own.filterable === false) {
      (errors[filter.key] ??= []).push("This field is not searchable");
      continue;
    }
    const value = sql`${productSpecs.values} -> ${own.key}`;
    if (own.kind === "number") {
      const number = (raw: number | null | undefined) => (raw === null || raw === undefined ? null : Number.isFinite(raw) ? raw : Number.NaN);
      const min = number(filter.min);
      const max = number(filter.max);
      if (Number.isNaN(min) || Number.isNaN(max) || (min !== null && max !== null && min > max)) {
        (errors[own.key] ??= []).push("From the smaller number to the larger");
        continue;
      }
      if (min === null && max === null) continue;
      const parts: SQL[] = [sql`jsonb_typeof(${value}) = 'number'`];
      if (min !== null) parts.push(sql`(${productSpecs.values} ->> ${own.key})::numeric >= ${min}`);
      if (max !== null) parts.push(sql`(${productSpecs.values} ->> ${own.key})::numeric <= ${max}`);
      conditions.push(and(...parts)!);
    } else if (own.kind === "choice") {
      const asked = (filter.anyOf ?? []).map((each) => each.trim().toLowerCase()).filter(Boolean);
      if (asked.length === 0) continue;
      conditions.push(sql`lower(${productSpecs.values} ->> ${own.key}) in (${sql.join(asked.map((each) => sql`${each}`), sql`, `)})`);
    } else if (own.kind === "yes_no") {
      if (filter.is === null || filter.is === undefined) continue;
      conditions.push(filter.is ? sql`${value} = 'true'::jsonb` : sql`coalesce(${value}, 'false'::jsonb) = 'false'::jsonb`);
    } else {
      const word = (filter.contains ?? "").trim();
      if (!word) continue;
      conditions.push(sql`(${productSpecs.values} ->> ${own.key}) ilike ${`%${escapeLike(word)}%`}`);
    }
  }
  return { conditions, errors };
}

async function rowsOf(where: SQL | undefined, options: { locationId: string | null; inStock: boolean; limit: number }): Promise<SpecProductRow[]> {
  const here = options.locationId
    ? sql<string | null>`(select sum(${availableSql()}) from ${stockLevels} where ${stockLevels.productId} = ${products._id} and ${stockLevels.locationId} = ${options.locationId})`
    : sql<string | null>`null`;
  const rows = await db
    .select({
      productId: products._id,
      name: products.name,
      sku: products.sku,
      price: products.price,
      brandId: brands._id,
      brandName: brands.name,
      modelId: deviceModels._id,
      modelName: deviceModels.name,
      modelCode: deviceModels.code,
      releasedOn: deviceModels.releasedOn,
      values: productSpecs.values,
      stockHere: here,
    })
    .from(products)
    .leftJoin(productSpecs, eq(productSpecs.productId, products._id))
    .leftJoin(brands, eq(brands._id, products.brandId))
    .leftJoin(modelProducts, eq(modelProducts.productId, products._id))
    .leftJoin(deviceModels, eq(deviceModels._id, modelProducts.modelId))
    .where(and(eq(products.status, "active"), where, options.inStock && options.locationId ? sql`coalesce(${here}, 0) > 0` : undefined))
    .orderBy(sql`${deviceModels.releasedOn} desc nulls last`, asc(products.name), asc(products._id))
    .limit(options.limit);
  return rows.map((row) => ({
    productId: row.productId,
    name: row.name,
    sku: row.sku ?? null,
    price: Number(row.price),
    brand: row.brandId ? { id: row.brandId, name: row.brandName ?? "" } : null,
    model: row.modelId ? { id: row.modelId, name: row.modelName ?? "", code: row.modelCode ?? null, releasedOn: row.releasedOn ?? null } : null,
    values: (row.values ?? {}) as Record<string, SpecValue>,
    stockHere: options.locationId ? Number(Number(row.stockHere ?? 0).toFixed(6)) : null,
  }));
}

const idOrNull = (value: string | null | undefined, field: string, errors: Record<string, string[]>) => {
  if (!value) return null;
  if (!isValidId(value)) {
    (errors[field] ??= []).push("Unknown");
    return null;
  }
  return value.toLowerCase();
};

/**
 * The catalogue's active products that meet every condition, the newest model first, then by name; a product with a
 * specification or a model only (one with neither is not a device to find), unless a word was typed.
 */
export async function findBySpec(query: SpecFindQuery): Promise<{ fields: SpecFieldView[]; products: SpecProductRow[] }> {
  const fields = await activeSpecFields();
  const errors: Record<string, string[]> = {};
  const brandId = idOrNull(query.brandId, "brandId", errors);
  const modelId = idOrNull(query.modelId, "modelId", errors);
  const locationId = idOrNull(query.locationId, "locationId", errors);
  const releasedFrom = query.releasedFrom || null;
  const releasedTo = query.releasedTo || null;
  if (releasedFrom && !isCalendarDay(releasedFrom)) (errors.releasedFrom ??= []).push("Choose a date");
  if (releasedTo && !isCalendarDay(releasedTo)) (errors.releasedTo ??= []).push("Choose a date");
  if (releasedFrom && releasedTo && releasedFrom > releasedTo) (errors.releasedTo ??= []).push("On or after the first day");
  const found = specFilterConditions(fields, query.filters ?? []);
  Object.assign(errors, found.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const conditions: SQL[] = [...found.conditions];
  const word = (query.q ?? "").trim();
  if (word) {
    const like = `%${escapeLike(word)}%`;
    conditions.push(or(ilike(products.name, like), ilike(products.sku, like), ilike(deviceModels.name, like), ilike(deviceModels.code, like), ilike(brands.name, like))!);
  } else {
    conditions.push(sql`(${productSpecs._id} is not null or ${modelProducts._id} is not null)`);
  }
  if (brandId) conditions.push(eq(products.brandId, brandId));
  if (modelId) conditions.push(eq(modelProducts.modelId, modelId));
  if (releasedFrom) conditions.push(sql`${deviceModels.releasedOn} >= ${releasedFrom}`);
  if (releasedTo) conditions.push(sql`${deviceModels.releasedOn} <= ${releasedTo}`);
  if (locationId) {
    const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
    if (!branch) throw new ValidationError({ locationId: ["Unknown branch"] });
  }
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), SPEC_FIND_LIMIT);
  return { fields, products: await rowsOf(and(...conditions), { locationId, inStock: query.inStock === true, limit }) };
}

/** Two to four products side by side, in the order asked: the active fields any of them has a value for, in order. */
export async function compareProducts(ids: readonly string[], options: { locationId?: string | null } = {}): Promise<{ fields: SpecFieldView[]; products: SpecProductRow[] }> {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (unique.length < 2 || unique.length > COMPARE_MAX) throw new ValidationError({ ids: [`Two to ${COMPARE_MAX} products`] });
  if (unique.some((id) => !isValidId(id))) throw new ValidationError({ ids: ["Unknown product"] });
  const errors: Record<string, string[]> = {};
  const locationId = idOrNull(options.locationId, "locationId", errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const rows = await rowsOf(inArray(products._id, unique), { locationId, inStock: false, limit: COMPARE_MAX });
  if (rows.length !== unique.length) throw new NotFoundError("Product not found");
  const ordered = unique.map((id) => rows.find((row) => row.productId === id)!);
  // BT A shared (D-774): only the fields the shop compares.
  const fields = (await activeSpecFields()).filter((each) => each.comparable !== false && ordered.some((row) => row.values[each.key] !== undefined));
  return { fields, products: ordered };
}
