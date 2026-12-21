import "server-only";

import { and, asc, gte, inArray, lt, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { isUniqueViolation } from "@/lib/api/errors";
import type { StockFilter } from "@/lib/inventory/stock-status";
import { db } from "@/lib/pg/client";
import { locations, products, productVariants, units } from "@/lib/pg/schema";
import { TransactionRetryError, type Executor, type Tx } from "@/lib/pg/transaction";

/**
 * What the inventory services share on PostgreSQL, where MongoDB and
 * Mongoose did these things for them: the handle a query runs on, the
 * viewer's branches as a condition, the catalogue rows a stock document
 * snapshots, the actor columns, a lost race told apart from a real refusal,
 * and the sort order the inventory list's collation gave.
 *
 * Inside a transaction every read runs one after the other: one client holds
 * the transaction, and it takes one query at a time (pg 9 refuses two).
 * Outside one, reads may run side by side on the pool.
 */

/** The caller's transaction when there is one, else the pool. */
export function executorOf(tx?: Tx | null): Executor {
  return tx ?? db;
}

/**
 * An id as it is stored: lower case. MongoDB read an ObjectId given in either
 * case as the same id; a `varchar` compares case and all.
 */
export function idOf(value: unknown): string {
  return String(value).toLowerCase();
}

/** `<product>|<variant or "">`: one item, as every inventory map keys it. */
export function itemKey(item: { productId: unknown; variantId?: unknown }): string {
  return `${String(item.productId)}|${item.variantId ? String(item.variantId) : ""}`;
}

/**
 * The viewer's branches as a condition on `column` (Mongo's `locationFilter`):
 * none for someone who sees every branch, nothing at all for someone who sees
 * none.
 */
export function inScope(scope: LocationScope, column: AnyColumn | SQL): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  return inArray(column as AnyColumn, scope.locationIds.map(idOf));
}

/**
 * Rows of a stock table (levels, batches) for exactly these items at their
 * branches, `levelKey`s (`<product>|<variant or "">|<branch>`). The product
 * and branch lists let the planner use the tables' indexes; the tuple
 * condition keeps out another variant of the same product, so a lock taken
 * with it holds only the rows the call moves.
 */
export function atItems(table: { productId: AnyColumn; variantId: AnyColumn; locationId: AnyColumn }, keys: readonly string[]): SQL {
  const triples = [...new Set(keys)].map((key) => key.split("|") as [string, string, string]);
  const productIds = [...new Set(triples.map(([productId]) => productId))];
  const locationIds = [...new Set(triples.map(([, , locationId]) => locationId))];
  const tuples = sql.join(
    triples.map(([productId, variantId, locationId]) => sql`(${productId}::varchar, ${variantId}::varchar, ${locationId}::varchar)`),
    sql`, `,
  );
  return sql`${inArray(table.productId, productIds)} and ${inArray(table.locationId, locationIds)}
    and (${table.productId}, coalesce(${table.variantId}, ''), ${table.locationId}) in (${tuples})`;
}

/** Either column in the viewer's branches: a transfer is visible to both of its ends. */
export function eitherInScope(scope: LocationScope, first: AnyColumn, second: AnyColumn): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.map(idOf);
  return or(inArray(first, ids), inArray(second, ids));
}

/** A period's instants, `[from, to)`: the inventory lists' Date filter (lib/inventory/inventory-period.ts). */
export interface DateWindow {
  from: Date;
  to: Date;
}

/** `column` inside the window: Mongo's `{ $gte, $lt }`. */
export function withinWindow(column: AnyColumn, window: DateWindow | null): SQL | undefined {
  return window ? and(gte(column, window.from), lt(column, window.to)) : undefined;
}

// ---------------------------------------------------------------------------
// Lost races
// ---------------------------------------------------------------------------

/**
 * A unique-key collision inside a unit of work means a concurrent request
 * created the same row, or used the same key, a moment ago: run the whole
 * unit again, where the winner's rows are visible. Any other error is
 * thrown as it is.
 */
export function retryOnUnique(error: unknown, message: string): never {
  if (isUniqueViolation(error)) throw new TransactionRetryError(message, error);
  throw error;
}

// ---------------------------------------------------------------------------
// Who did it
// ---------------------------------------------------------------------------

/** Mongo's `{ userId, name }` actor snapshot, as the two columns a table keeps it in. */
export interface ActorSnapshot {
  userId: string | null;
  name: string | null;
}

/** An actor as stored: a valid user id (or none) and the name, cut to the column's 120 characters. */
export function actorOf(actor: { userId?: string | null; name?: string | null } | undefined, isId: (value: string) => boolean): ActorSnapshot {
  const userId = actor?.userId && isId(actor.userId) ? idOf(actor.userId) : null;
  const name = actor?.name?.trim() ? actor.name.trim().slice(0, 120) : null;
  return { userId, name };
}

/** The actor back as the Mongo sub-document read: absent fields left out. */
export function actorView(userId: string | null, name: string | null): { userId?: string; name?: string } {
  return { ...(userId ? { userId } : {}), ...(name ? { name } : {}) };
}

// ---------------------------------------------------------------------------
// The catalogue rows stock documents read
// ---------------------------------------------------------------------------

export interface StockVariantRow {
  _id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  skuNormalized: string | null;
  barcodeNormalized: string | null;
  cost: number | null;
  reorderLevel: number | null;
}

export interface StockProductRow {
  _id: string;
  name: string;
  kind: string;
  status: string;
  trackStock: boolean;
  allowNegative: boolean;
  trackBatches: boolean;
  /** Days a batch keeps from the day it was made; null: none. */
  shelfLifeDays: number | null;
  unitId: string | null;
  sku: string | null;
  barcode: string | null;
  skuNormalized: string | null;
  barcodeNormalized: string | null;
  cost: number | null;
  reorderLevel: number | null;
  defaultSupplierId: string | null;
  /** In the product's own order (`position`); empty for a product without variants. */
  variants: StockVariantRow[];
  /** The product's unit, null for none (whole units). */
  unit: { symbol: string; decimals: number } | null;
}

const PRODUCT_COLUMNS = {
  _id: products._id,
  name: products.name,
  kind: products.kind,
  status: products.status,
  trackStock: products.trackStock,
  allowNegative: products.allowNegative,
  trackBatches: products.trackBatches,
  shelfLifeDays: products.shelfLifeDays,
  unitId: products.unitId,
  sku: products.sku,
  barcode: products.barcode,
  skuNormalized: products.skuNormalized,
  barcodeNormalized: products.barcodeNormalized,
  cost: products.cost,
  reorderLevel: products.reorderLevel,
  defaultSupplierId: products.defaultSupplierId,
};

const VARIANT_COLUMNS = {
  _id: productVariants._id,
  productId: productVariants.productId,
  name: productVariants.name,
  sku: productVariants.sku,
  barcode: productVariants.barcode,
  skuNormalized: productVariants.skuNormalized,
  barcodeNormalized: productVariants.barcodeNormalized,
  cost: productVariants.cost,
  reorderLevel: productVariants.reorderLevel,
};

/**
 * Products with their variants and unit, by id: what the Mongo services read
 * with `Product.find(…).lean()` and a `Unit.find` beside it. `where` narrows
 * the products further (a status, a code); without ids it reads every
 * product the condition names.
 */
export async function readStockProducts(
  executor: Executor,
  options: { ids?: readonly string[]; where?: SQL },
): Promise<Map<string, StockProductRow>> {
  const out = new Map<string, StockProductRow>();
  if (options.ids && options.ids.length === 0) return out;
  const conditions = [options.ids ? inArray(products._id, [...new Set(options.ids.map(idOf))]) : undefined, options.where];
  const rows = await executor.select(PRODUCT_COLUMNS).from(products).where(and(...conditions));
  if (rows.length === 0) return out;
  const ids = rows.map((row) => row._id);
  const variants = await executor
    .select(VARIANT_COLUMNS)
    .from(productVariants)
    .where(inArray(productVariants.productId, ids))
    .orderBy(asc(productVariants.productId), asc(productVariants.position));
  const unitIds = [...new Set(rows.map((row) => row.unitId).filter((id): id is string => Boolean(id)))];
  const unitRows = unitIds.length
    ? await executor.select({ _id: units._id, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, unitIds))
    : [];
  const unitById = new Map(unitRows.map((unit) => [unit._id, { symbol: unit.symbol, decimals: unit.decimals }]));
  for (const row of rows) out.set(row._id, { ...row, variants: [], unit: row.unitId ? (unitById.get(row.unitId) ?? null) : null });
  for (const { productId, ...variant } of variants) out.get(productId)?.variants.push(variant);
  return out;
}

export interface StockLocationRow {
  _id: string;
  name: string;
  code: string | null;
  isActive: boolean;
  isDefault: boolean;
  stocksInventory: boolean;
}

const LOCATION_COLUMNS = {
  _id: locations._id,
  name: locations.name,
  code: locations.code,
  isActive: locations.isActive,
  isDefault: locations.isDefault,
  stocksInventory: locations.stocksInventory,
};

/** Branches by id. */
export async function readLocations(executor: Executor, ids: readonly unknown[]): Promise<Map<string, StockLocationRow>> {
  const unique = [...new Set(ids.filter(Boolean).map(idOf))];
  if (unique.length === 0) return new Map();
  const rows = await executor.select(LOCATION_COLUMNS).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row._id, row]));
}

/** Branch names by id; a branch that is gone reads as "". */
export async function locationNames(ids: readonly unknown[], executor: Executor = db): Promise<Map<string, string>> {
  const rows = await readLocations(executor, ids);
  return new Map([...rows].map(([id, row]) => [id, row.name]));
}

/**
 * The branches that hold stock and are switched on, default first, then by
 * name (Mongo's `.sort({ isDefault: -1, name: 1 })`, its binary order), with
 * an extra condition (the viewer's scope).
 */
export async function activeStockLocationRows(where?: SQL, executor: Executor = db): Promise<StockLocationRow[]> {
  return executor
    .select(LOCATION_COLUMNS)
    .from(locations)
    .where(and(sql`${locations.isActive}`, sql`${locations.stocksInventory}`, where))
    .orderBy(sql`${locations.isDefault} desc`, sql`${locations.name} collate "C"`, asc(locations._id));
}

/**
 * `matchesStockFilter` (lib/inventory/stock-status.ts) as a SQL condition
 * over two expressions, an on-hand figure and a reorder point; undefined: no
 * filter. The inventory list and the low-stock list read their stock tabs
 * through it, so a filter means the same in the database as on screen.
 */
export function stockFilterSql(filter: StockFilter, onHand: SQL, reorderPoint: SQL): SQL | undefined {
  if (filter === "in") return sql`${onHand} > 0`;
  if (filter === "low") return sql`(${onHand} > 0 and ${onHand} <= ${reorderPoint})`;
  if (filter === "out") return sql`${onHand} <= 0`;
  if (filter === "negative") return sql`${onHand} < 0`;
  return undefined;
}

// Sorting as MongoDB's collation did: lib/pg/list-order.ts, beside the order a clicked header asks for.
export { naturalSortKey } from "@/lib/pg/list-order";
