import "server-only";

import { inArray, sql } from "drizzle-orm";
import { idOf } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { dispatchNotification, staffRecipients } from "@/lib/notifications/dispatch";
import { locations, products, productVariants, stockLevels, stockMovements, stockSerials } from "@/lib/pg/schema";
import { setProductStockCache } from "@/lib/products/product-stock-cache";

/**
 * Proof that the ledger adds up, and the repair for the one thing that may
 * drift: the products' cached totals.
 *
 * - A stock level must equal the sum of its movements (every change is a
 *   movement, `opening` included). Nothing here repairs a level: a difference
 *   means a writer went around the ledger, which is a bug to find, not a
 *   number to overwrite.
 * - `products.stock` and `product_variants.stock` must equal the sum of the
 *   levels. A cache that drifted (a crash between two writes is impossible
 *   inside the transaction, but a restore from backup is not) is rewritten by
 *   `repairProductStockCaches`.
 *
 * G1's reconcile and Q1's money-and-stock gate call `findLedgerDrift`.
 */

const TOLERANCE = 1e-6;

export interface LevelDrift {
  productId: string;
  variantId: string | null;
  locationId: string;
  onHand: number;
  movementSum: number;
}

export interface CacheDrift {
  productId: string;
  /** Absent for the product's own total. */
  variantId?: string;
  cached: number;
  fromLevels: number;
}

export interface LedgerDrift {
  levels: LevelDrift[];
  caches: CacheDrift[];
}

const keyOf = (key: { productId: string; variantId: string | null; locationId: string }) => `${key.productId}|${key.variantId ?? ""}|${key.locationId}`;

const ids = (productIds?: readonly string[]) => (productIds?.length ? [...new Set(productIds.map(idOf))] : null);

/** Levels that differ from their movements, and caches that differ from their levels. Empty arrays when it all adds up. */
export async function findLedgerDrift(options: { productIds?: readonly string[] } = {}): Promise<LedgerDrift> {
  const only = ids(options.productIds);

  const [sums, levels] = await Promise.all([
    db
      .select({
        productId: stockMovements.productId,
        variantId: stockMovements.variantId,
        locationId: stockMovements.locationId,
        sum: sql<number>`sum(${stockMovements.qty})`.mapWith(parseNumeric),
      })
      .from(stockMovements)
      .where(only ? inArray(stockMovements.productId, only) : undefined)
      .groupBy(stockMovements.productId, stockMovements.variantId, stockMovements.locationId),
    db
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand })
      .from(stockLevels)
      .where(only ? inArray(stockLevels.productId, only) : undefined),
  ]);

  const sumByLevel = new Map(sums.map((row) => [keyOf(row), row.sum]));
  const levelDrift: LevelDrift[] = [];
  const seen = new Set<string>();

  for (const level of levels) {
    const key = keyOf(level);
    seen.add(key);
    const movementSum = roundQuantity(sumByLevel.get(key) ?? 0);
    if (Math.abs(level.onHand - movementSum) > TOLERANCE) {
      levelDrift.push({ productId: level.productId, variantId: level.variantId ?? null, locationId: level.locationId, onHand: level.onHand, movementSum });
    }
  }
  for (const [key, sum] of sumByLevel) {
    if (seen.has(key) || Math.abs(sum) <= TOLERANCE) continue;
    const [productId, variantId, locationId] = key.split("|") as [string, string, string];
    levelDrift.push({ productId, variantId: variantId || null, locationId, onHand: 0, movementSum: roundQuantity(sum) });
  }

  return { levels: levelDrift, caches: await findCacheDrift(options.productIds) };
}

async function levelTotals(productIds?: readonly string[]) {
  const only = ids(productIds);
  const rows = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, sum: sql<number>`sum(${stockLevels.onHand})`.mapWith(parseNumeric) })
    .from(stockLevels)
    .where(only ? inArray(stockLevels.productId, only) : undefined)
    .groupBy(stockLevels.productId, stockLevels.variantId);
  const perProduct = new Map<string, number>();
  const perVariant = new Map<string, number>();
  for (const row of rows) {
    perProduct.set(row.productId, (perProduct.get(row.productId) ?? 0) + row.sum);
    if (row.variantId) perVariant.set(`${row.productId}|${row.variantId}`, row.sum);
  }
  return { perProduct, perVariant };
}

/** Products with their variants' ids and caches, in the variants' own order. */
async function productCaches(productIds?: readonly string[]) {
  const only = ids(productIds);
  const [rows, variants] = await Promise.all([
    db.select({ _id: products._id, stock: products.stock }).from(products).where(only ? inArray(products._id, only) : undefined),
    db
      .select({ _id: productVariants._id, productId: productVariants.productId, stock: productVariants.stock })
      .from(productVariants)
      .where(only ? inArray(productVariants.productId, only) : undefined)
      .orderBy(productVariants.productId, productVariants.position),
  ]);
  const byProduct = new Map(rows.map((row) => [row._id, { ...row, variants: [] as Array<{ _id: string; stock: number }> }]));
  for (const variant of variants) byProduct.get(variant.productId)?.variants.push({ _id: variant._id, stock: variant.stock });
  return [...byProduct.values()];
}

async function findCacheDrift(productIds?: readonly string[]): Promise<CacheDrift[]> {
  const [{ perProduct, perVariant }, rows] = await Promise.all([levelTotals(productIds), productCaches(productIds)]);

  const drift: CacheDrift[] = [];
  for (const product of rows) {
    const id = product._id;
    const fromLevels = roundQuantity(perProduct.get(id) ?? 0);
    if (Math.abs(product.stock - fromLevels) > TOLERANCE) {
      drift.push({ productId: id, cached: product.stock, fromLevels });
    }
    for (const variant of product.variants) {
      const variantTotal = roundQuantity(perVariant.get(`${id}|${variant._id}`) ?? 0);
      if (Math.abs(variant.stock - variantTotal) > TOLERANCE) {
        drift.push({ productId: id, variantId: variant._id, cached: variant.stock, fromLevels: variantTotal });
      }
    }
  }
  return drift;
}

// ---------------------------------------------------------------------------
// CRM 2 P37: serial numbers against the levels
// ---------------------------------------------------------------------------

export interface SerialDrift {
  productId: string;
  productName: string;
  variantId: string | null;
  locationId: string;
  locationName: string;
  /** What the ledger's level holds. */
  onHand: number;
  /** The units `in_stock` there. */
  serials: number;
}

/**
 * For every item that keeps serial numbers, at every branch: the units
 * `in_stock` must be as many as the level holds. A difference is reported,
 * never repaired: a unit sold offline twice, units on hand from before Track
 * serials was on, or a writer that went around lib/inventory/serials.ts.
 */
export async function findSerialDrift(): Promise<SerialDrift[]> {
  const rows = await db.execute<{
    product_id: string;
    product_name: string;
    variant_id: string | null;
    location_id: string;
    location_name: string;
    on_hand: string | number | null;
    serials: string | number | null;
  }>(sql`
    with tracked as (select id, name from ${products} where track_serials),
    levels as (
      select l.product_id, l.variant_id, l.location_id, l.on_hand from ${stockLevels} l join tracked t on t.id = l.product_id
    ),
    units as (
      select s.product_id, s.variant_id, s.location_id, count(*) as serials
      from ${stockSerials} s join tracked t on t.id = s.product_id
      where s.status = 'in_stock'
      group by s.product_id, s.variant_id, s.location_id
    )
    select coalesce(l.product_id, u.product_id) as product_id, t.name as product_name,
      coalesce(l.variant_id, u.variant_id) as variant_id, coalesce(l.location_id, u.location_id) as location_id,
      loc.name as location_name, coalesce(l.on_hand, 0) as on_hand, coalesce(u.serials, 0) as serials
    from levels l
    full join units u on u.product_id = l.product_id and u.variant_id is not distinct from l.variant_id and u.location_id = l.location_id
    join tracked t on t.id = coalesce(l.product_id, u.product_id)
    join ${locations} loc on loc.id = coalesce(l.location_id, u.location_id)
    where coalesce(l.on_hand, 0) <> coalesce(u.serials, 0)
    order by t.name, loc.name`);
  return rows.rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    variantId: row.variant_id ?? null,
    locationId: row.location_id,
    locationName: row.location_name,
    onHand: roundQuantity(parseNumeric(row.on_hand ?? 0)),
    serials: Number(row.serials ?? 0),
  }));
}

/**
 * The nightly serial check (P37, from the scheduled reconcile): the items
 * whose units in stock and level differ go to the people who adjust stock,
 * once a day.
 */
export async function runSerialCheck(now = new Date()): Promise<{ itemsOff: number }> {
  const drift = await findSerialDrift();
  if (drift.length > 0) {
    const listed = drift
      .slice(0, 5)
      .map((row) => `${row.productName} @ ${row.locationName}: ${row.serials}/${row.onHand}`)
      .join("; ");
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "inventory.adjust" }).catch(() => []),
      link: "/inventory",
      data: { itemsOff: drift.length },
      dedupeKey: `serial_check:${now.toISOString().slice(0, 10)}`,
      render: (t) => ({
        title: t("reconcile.serials.title", "Serial numbers do not match the stock"),
        message: t("reconcile.serials.message", "Last night's check found {count} items whose serial numbers in stock differ from the stock level: {items}. Count them, or register their serial numbers.", {
          count: drift.length,
          items: listed,
        }),
      }),
    }).catch(() => undefined);
  }
  return { itemsOff: drift.length };
}

/** Rewrites the cached totals of the given products (all of them without a list) from their levels. Returns how many products changed. */
export async function repairProductStockCaches(options: { productIds?: readonly string[] } = {}): Promise<number> {
  const drift = await findCacheDrift(options.productIds);
  const changed = [...new Set(drift.map((entry) => entry.productId))];

  for (const productId of changed) {
    const [product] = await productCaches([productId]);
    if (!product) continue;
    const { perProduct, perVariant } = await levelTotals([productId]);
    if (product.variants.length > 0) {
      await setProductStockCache(productId, {
        variants: Object.fromEntries(product.variants.map((variant) => [variant._id, roundQuantity(perVariant.get(`${productId}|${variant._id}`) ?? 0)])),
      });
    } else {
      await setProductStockCache(productId, { stock: roundQuantity(perProduct.get(productId) ?? 0) });
    }
  }
  return changed.length;
}
