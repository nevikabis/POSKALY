import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { crossSellLinks, products } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * BT T3 Electronics (D-771; 00-shared-foundations.md "Cross-sell suggestions", F4): the optional items a till suggests
 * beside a product in the sale (a screen guard and a case with a phone, a memory card with a camera), a shared feature any
 * shop may switch on (Settings → POS "Cross-sell"; both electronics types start with it on).
 *
 * A product's suggestions are other active products, in the owner's order, saved whole from the product page's card (at most
 * `CROSS_SELL_LIMIT`). The till catalogue carries each product's list (`POSProduct.crossSell`, ids) while the switch is on;
 * the till shows those not in the sale yet and in stock at its branch, one tap adding one as a tap on its card would. It is a
 * suggestion, never a price: the item sells at its own price, through the same sale.
 *
 * Reads always answer; a save while the switch is off is refused.
 */

export const CROSS_SELL_LIMIT = 12;
export const CROSS_SELL_OFF_MESSAGE = "Cross-sell is switched off in Settings → POS";

export interface CrossSellItem {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  status: string;
}

export interface CrossSellView {
  productId: string;
  productName: string;
  /** What the till suggests beside this product, in order. */
  suggestions: CrossSellItem[];
  /** The products that suggest this one. */
  suggestedWith: CrossSellItem[];
}

export async function crossSellOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizePosSettings((settings as { pos?: unknown }).pos).crossSell === true;
}

async function productOf(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [row] = await executor.select({ id: products._id, name: products.name }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Product not found");
  return { id: String(row.id), name: row.name };
}

const itemOf = (row: { id: string; name: string; sku: string | null; price: number | string; status: string }): CrossSellItem => ({
  id: String(row.id),
  name: row.name,
  sku: row.sku ?? null,
  price: Number(row.price),
  status: row.status,
});

const itemColumns = { id: products._id, name: products.name, sku: products.sku, price: products.price, status: products.status };

export async function readCrossSell(productId: string, executor: Executor = db): Promise<CrossSellView> {
  const product = await productOf(productId, executor);
  const [suggestions, suggestedWith] = await Promise.all([
    executor
      .select(itemColumns)
      .from(crossSellLinks)
      .innerJoin(products, eq(products._id, crossSellLinks.suggestedProductId))
      .where(eq(crossSellLinks.productId, product.id))
      .orderBy(asc(crossSellLinks.sort), asc(products.name)),
    executor
      .select(itemColumns)
      .from(crossSellLinks)
      .innerJoin(products, eq(products._id, crossSellLinks.productId))
      .where(eq(crossSellLinks.suggestedProductId, product.id))
      .orderBy(asc(products.name))
      .limit(100),
  ]);
  return { productId: product.id, productName: product.name, suggestions: suggestions.map(itemOf), suggestedWith: suggestedWith.map(itemOf) };
}

/** The list as it is kept, or its problems (pure). */
export function crossSellProblems(productId: string, ids: readonly string[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (message: string) => (errors.productIds ??= []).push(message);
  const list = ids.map((id) => String(id).toLowerCase());
  if (list.some((id) => !isValidId(id))) add("A product was not found");
  if (list.includes(productId.toLowerCase())) add("A product does not suggest itself");
  if (new Set(list).size !== list.length) add("Each product once");
  if (list.length > CROSS_SELL_LIMIT) add(`At most ${CROSS_SELL_LIMIT} suggestions`);
  return errors;
}

/** Save a product's suggestions whole, in the order given (an empty list clears them). */
export async function saveCrossSell(productId: string, productIds: readonly string[]): Promise<CrossSellView> {
  if (!(await crossSellOn())) throw new ValidationError(CROSS_SELL_OFF_MESSAGE);
  return withTransaction("crossSell.save", async (tx: Tx) => {
    const product = await productOf(productId, tx);
    const problems = crossSellProblems(product.id, productIds);
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    const list = productIds.map((id) => id.toLowerCase());
    if (list.length > 0) {
      const found = await tx.select({ id: products._id, status: products.status, kind: products.kind }).from(products).where(inArray(products._id, list));
      if (found.length !== list.length) throw new ValidationError({ productIds: ["A product was not found"] });
      if (found.some((row) => row.status !== "active")) throw new ValidationError({ productIds: ["Only an active product is suggested"] });
    }
    await tx.delete(crossSellLinks).where(eq(crossSellLinks.productId, product.id));
    if (list.length > 0) {
      await tx.insert(crossSellLinks).values(list.map((id, sort) => ({ _id: newId(), productId: product.id, suggestedProductId: id, sort })));
    }
    return readCrossSell(product.id, tx);
  });
}

/**
 * The till catalogue's products with their suggestions (`POSProduct.crossSell`: the active, for-sale products in order),
 * while Settings → POS "Cross-sell" is on. One read of the listed ids; the switch is read only when one of them has some.
 */
export async function withCrossSell<T extends { _id: string; crossSell?: string[] }>(items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const ids = [...new Set(items.map((item) => item._id))];
  const rows = await db
    .select({ productId: crossSellLinks.productId, suggested: crossSellLinks.suggestedProductId })
    .from(crossSellLinks)
    .innerJoin(products, eq(products._id, crossSellLinks.suggestedProductId))
    .where(and(inArray(crossSellLinks.productId, ids), eq(products.status, "active"), sql`true`))
    .orderBy(asc(crossSellLinks.productId), asc(crossSellLinks.sort));
  if (rows.length === 0 || !(await crossSellOn())) return items;
  const byProduct = new Map<string, string[]>();
  for (const row of rows) {
    const list = byProduct.get(String(row.productId)) ?? [];
    list.push(String(row.suggested));
    byProduct.set(String(row.productId), list);
  }
  return items.map((item) => {
    const list = byProduct.get(item._id);
    return list ? { ...item, crossSell: list } : item;
  });
}
