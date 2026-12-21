import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { unchanged } from "@/lib/catalog/db-helpers";
import { products, productVariants } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";

/**
 * The only writers of a product's stock caches: `products.stock` (on hand
 * across every branch and variant) and `product_variants.stock` (each
 * variant's, across branches). The truth is `stock_levels`; the stock ledger
 * (I1) calls these in the same transaction as the movement, so a list screen
 * never shows a figure the ledger does not hold.
 *
 * Both leave `updated_at` as it is: a stock movement is not an edit of the
 * product, so `updatedAt` stays the catalogue's version. The editor and the
 * quick edit pin their saves to it (lib/products/product-service.ts), and a
 * sale landing while a manager edits the price must not turn the save into
 * a 412. The caches stay right without that pin: an edit never writes them,
 * and a movement writing the same product meanwhile makes one of the two
 * transactions retry.
 *
 * Given no transaction, each call runs in one of its own: the product's
 * total and its variants' move together or not at all.
 */

export interface StockCacheDelta {
  /** Absent for a product without variants. */
  variantId?: string | null;
  /** Signed: + received, − sold. */
  delta: number;
}

/** One product's change by these deltas: its total and each variant's; null for no change. */
function cacheChange(deltas: readonly StockCacheDelta[]): { total: number; byVariant: Map<string, number> } | null {
  const byVariant = new Map<string, number>();
  let total = 0;
  for (const { variantId, delta } of deltas) {
    if (!Number.isFinite(delta) || delta === 0) continue;
    total += delta;
    if (variantId) byVariant.set(variantId, (byVariant.get(variantId) ?? 0) + delta);
  }
  if (total === 0 && byVariant.size === 0) return null;
  return { total, byVariant };
}

/** `work` in the caller's transaction, else in one of its own. */
function inTransaction(label: string, tx: Tx | null | undefined, work: (tx: Tx) => Promise<void>): Promise<void> {
  return tx ? work(tx) : withTransaction(label, work);
}

/**
 * Moves the caches by signed deltas, atomically (`stock = stock + delta`).
 * For a variant product each delta moves its variant and the product total
 * together, so `stock` stays the sum of the variants' counts.
 */
export async function incrementProductStockCache(
  productId: string,
  deltas: StockCacheDelta[],
  tx?: Tx | null,
): Promise<void> {
  await incrementProductStockCaches(new Map([[productId, deltas]]), tx);
}

/**
 * `incrementProductStockCache` for many products in one round trip: the
 * stock ledger moves every product a call touched at once (inventory audit
 * G8 — a 2,000-row opening import was 2,000 writes here alone). Two
 * statements, however many products: the totals, then the variants.
 */
export async function incrementProductStockCaches(
  byProduct: ReadonlyMap<string, StockCacheDelta[]>,
  tx?: Tx | null,
): Promise<void> {
  const changes = [...byProduct].flatMap(([productId, deltas]) => {
    const change = cacheChange(deltas);
    return change ? [{ productId, ...change }] : [];
  });
  if (changes.length === 0) return;
  const variants = changes.flatMap(({ productId, byVariant }) =>
    [...byVariant].map(([variantId, delta]) => ({ productId, variantId, delta })),
  );

  await inTransaction("product.stock-cache.increment", tx, async (unit) => {
    await unit.execute(sql`
      update ${products} as p set stock = p.stock + v.delta
      from (values ${sql.join(
        changes.map((change) => sql`(${change.productId}::varchar, ${change.total}::numeric)`),
        sql`, `,
      )}) as v(id, delta)
      where p.id = v.id`);
    if (variants.length === 0) return;
    await unit.execute(sql`
      update ${productVariants} as pv set stock = pv.stock + v.delta
      from (values ${sql.join(
        variants.map((variant) => sql`(${variant.variantId}::varchar, ${variant.productId}::varchar, ${variant.delta}::numeric)`),
        sql`, `,
      )}) as v(id, product_id, delta)
      where pv.id = v.id and pv.product_id = v.product_id`);
  });
}

/**
 * Overwrites the caches with totals worked out from `stock_levels` — the
 * reconcile path, and the ledger's after a count. `variants` maps a variant id
 * to its total; the product total is their sum when any are given.
 */
export async function setProductStockCache(
  productId: string,
  totals: { stock?: number; variants?: Record<string, number> },
  tx?: Tx | null,
): Promise<void> {
  const variants = Object.entries(totals.variants ?? {}).filter(([, value]) => Number.isFinite(value));

  let stock: number;
  if (variants.length > 0) {
    stock = variants.reduce((sum, [, value]) => sum + value, 0);
  } else if (typeof totals.stock === "number" && Number.isFinite(totals.stock)) {
    stock = totals.stock;
  } else {
    return;
  }

  await inTransaction("product.stock-cache.set", tx, async (unit) => {
    await unit
      .update(products)
      .set({ stock, updatedAt: unchanged(products.updatedAt) })
      .where(eq(products._id, productId));
    for (const [variantId, value] of variants) {
      await unit
        .update(productVariants)
        .set({ stock: value })
        .where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId)));
    }
  });
}
