import { and, asc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { categories, locations, priceListItems, priceLists, products, salesOrderLines, salesOrders, stockLevels, customers } from "@/lib/pg/schema";
import { checkPrice } from "../price-lists/price-list-store";
import { parseQuickOrder } from "./b2b-rules";
import type { B2bSession } from "./b2b-session";

/**
 * CG3 W3-T10 (COM-B4, COM-B5): what a company sees in the B2B portal's catalogue and quick order: the products it may
 * order at its own prices (the price lists W2-T4 resolve for the customer on the channel `b2b`: `checkPrice`), with the
 * stock a branch can promise. A viewer reads prices too; ordering is refused where the order is placed, not here.
 */

export const B2B_CHANNEL = "b2b";
export const CATALOGUE_PAGE = 24;
const LOW_STOCK_AT = 5;

export type StockWord = "in" | "low" | "out";

export interface CatalogueItem {
  /** The product id; the cart's key. */
  id: string;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  category: string | null;
  /** The company's price for one unit, and the shelf price (struck when it differs). */
  price: number;
  listPrice: number | null;
  /** "From Br 95.00 at 50+" without the currency: the lowest tier price and its quantity. */
  tier: { price: number; minQty: number } | null;
  stock: StockWord;
  stockCount: number | null;
  currency: string;
  orderedBefore: boolean;
}

/** The branch an order is placed at and priced at: where the company was first added, else the first branch. */
export async function branchForCustomer(customerId: string): Promise<string> {
  const db = getDb();
  const [customer] = await db.select({ at: customers.createdLocationId }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (customer?.at) {
    const [ok] = await db.select({ id: locations._id }).from(locations).where(and(eq(locations._id, customer.at), eq(locations.isActive, true))).limit(1);
    if (ok) return ok.id;
  }
  const [first] = await db.select({ id: locations._id }).from(locations).where(eq(locations.isActive, true)).orderBy(asc(locations._id)).limit(1);
  if (!first) throw new Error("The business has no branch to take orders at");
  return first.id;
}

async function freeStock(branchId: string, productIds: readonly string[]): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const rows = await getDb()
    .select({ productId: stockLevels.productId, free: sql<string>`sum(${stockLevels.onHand} - ${stockLevels.reserved})` })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, branchId), inArray(stockLevels.productId, [...productIds])))
    .groupBy(stockLevels.productId);
  return new Map(rows.map((row) => [row.productId, Math.max(0, Number(row.free))]));
}

function stockWord(tracked: boolean, free: number | undefined): { stock: StockWord; count: number | null } {
  if (!tracked) return { stock: "in", count: null };
  const units = free ?? 0;
  return { stock: units <= 0 ? "out" : units <= LOW_STOCK_AT ? "low" : "in", count: units };
}

/** The lowest tier above one unit of the lists that price this product, for the "from Br 95.00 at 50+" hint. */
async function tiersOf(productIds: readonly string[]): Promise<Map<string, { price: number; minQty: number }>> {
  if (productIds.length === 0) return new Map();
  const rows = await getDb()
    .select({ productId: priceListItems.productId, price: priceListItems.price, minQty: priceListItems.minQty })
    .from(priceListItems)
    .innerJoin(priceLists, eq(priceLists._id, priceListItems.priceListId))
    .where(and(inArray(priceListItems.productId, [...productIds]), eq(priceLists.status, "active"), sql`${priceListItems.price} is not null`, sql`${priceListItems.minQty} > 1`));
  const best = new Map<string, { price: number; minQty: number }>();
  for (const row of rows) {
    const price = Number(row.price);
    const earlier = best.get(row.productId);
    if (!earlier || price < earlier.price) best.set(row.productId, { price, minQty: Number(row.minQty) });
  }
  return best;
}

export interface CatalogueQuery {
  search?: string | null;
  categoryId?: string | null;
  orderedBefore?: boolean;
  /** The last product id of the page before. */
  after?: string | null;
  limit?: number;
}

export async function b2bCatalogue(session: B2bSession, query: CatalogueQuery): Promise<{ items: CatalogueItem[]; nextCursor: string | null; categories: Array<{ id: string; name: string }> }> {
  const db = getDb();
  const limit = Math.min(60, Math.max(1, query.limit ?? CATALOGUE_PAGE));
  const search = query.search?.trim();
  const before = db
    .select({ id: salesOrderLines.productId })
    .from(salesOrderLines)
    .innerJoin(salesOrders, eq(salesOrders._id, salesOrderLines.orderId))
    .where(and(eq(salesOrders.customerId, session.customerId), ne(salesOrders.status, "cancelled")));
  const where = and(
    eq(products.status, "active"),
    ne(products.kind, "combo"),
    inArray(products.kind, ["stock", "service"]),
    query.after ? sql`${products._id} > ${query.after}` : undefined,
    query.categoryId ? eq(products.categoryId, query.categoryId) : undefined,
    query.orderedBefore ? inArray(products._id, before) : undefined,
    search ? or(ilike(products.name, `%${search.replace(/[%_]/g, "\\$&")}%`), ilike(products.sku, `%${search.replace(/[%_]/g, "\\$&")}%`)) : undefined,
  );
  const rows = await db
    .select({ product: products, category: categories.name })
    .from(products)
    .leftJoin(categories, eq(categories._id, products.categoryId))
    .where(where)
    .orderBy(asc(products._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const ids = page.map((row) => row.product._id);
  const branch = await branchForCustomer(session.customerId);
  const [free, tiers, orderedRows] = await Promise.all([
    freeStock(branch, ids),
    tiersOf(ids),
    ids.length ? db.selectDistinct({ id: salesOrderLines.productId }).from(salesOrderLines).innerJoin(salesOrders, eq(salesOrders._id, salesOrderLines.orderId)).where(and(eq(salesOrders.customerId, session.customerId), inArray(salesOrderLines.productId, ids))) : Promise.resolve([]),
  ]);
  const ordered = new Set(orderedRows.map((row) => row.id));
  const items = await Promise.all(
    page.map(async ({ product, category }): Promise<CatalogueItem> => {
      const priced = await checkPrice({ customerId: session.customerId, productId: product._id, qty: 1, locationId: branch, channel: B2B_CHANNEL });
      const { stock, count } = stockWord(product.trackStock && product.kind === "stock", free.get(product._id));
      return {
        id: product._id,
        name: product.name,
        sku: product.sku ?? null,
        imageUrl: product.images?.[0] ?? null,
        category: category ?? null,
        price: priced.price,
        listPrice: priced.basePrice > priced.price ? priced.basePrice : null,
        tier: tiers.get(product._id) ?? null,
        stock,
        stockCount: count,
        currency: priced.currency,
        orderedBefore: ordered.has(product._id),
      };
    }),
  );
  const cats = await db.select({ id: categories._id, name: categories.name }).from(categories).orderBy(asc(categories.name)).limit(100);
  return { items, nextCursor: rows.length > limit ? page[page.length - 1]!.product._id : null, categories: cats };
}

/** A product's tiers for the product sheet (read-only matrix): the quantity and the unit price each tier gives. */
export async function b2bProductTiers(session: B2bSession, productId: string): Promise<{ price: number; tiers: Array<{ minQty: number; price: number }>; currency: string }> {
  const branch = await branchForCustomer(session.customerId);
  const base = await checkPrice({ customerId: session.customerId, productId, qty: 1, locationId: branch, channel: B2B_CHANNEL });
  const quantities = [1, 5, 10, 25, 50, 100];
  const seen = new Map<number, number>();
  for (const qty of quantities) {
    const priced = await checkPrice({ customerId: session.customerId, productId, qty, locationId: branch, channel: B2B_CHANNEL });
    if (![...seen.values()].includes(priced.price) || qty === 1) seen.set(qty, priced.price);
  }
  return { price: base.price, currency: base.currency, tiers: [...seen.entries()].map(([minQty, price]) => ({ minQty, price })) };
}

// ── Quick order ──────────────────────────────────────────────────────────────

export type QuickCheck = "ready" | "not_found" | "short" | "rounded";

export interface QuickOrderRow {
  row: number;
  sku: string;
  qty: number;
  check: QuickCheck;
  productId: string | null;
  name: string | null;
  imageUrl: string | null;
  unitPrice: number | null;
  lineTotal: number | null;
  /** The units of the item the branch can promise when `check` is `short`. */
  available: number | null;
  currency: string | null;
}

/** Reads the pasted text and says, line by line, what will be added to the cart; nothing is written. */
export async function checkQuickOrder(session: B2bSession, text: string): Promise<{ rows: QuickOrderRow[]; errors: Array<{ row: number; message: string }>; ready: number; needLook: number }> {
  const parsed = parseQuickOrder(text);
  const db = getDb();
  const skus = parsed.lines.map((line) => line.sku.toLowerCase());
  const found = skus.length
    ? await db.select().from(products).where(and(eq(products.status, "active"), ne(products.kind, "combo"), inArray(sql`lower(${products.sku})`, skus)))
    : [];
  const bySku = new Map(found.map((product) => [product.sku!.toLowerCase(), product]));
  const branch = await branchForCustomer(session.customerId);
  const free = await freeStock(branch, found.map((product) => product._id));
  const rows: QuickOrderRow[] = [];
  for (const line of parsed.lines) {
    const product = bySku.get(line.sku.toLowerCase());
    if (!product) {
      rows.push({ row: line.row, sku: line.sku, qty: line.qty, check: "not_found", productId: null, name: null, imageUrl: null, unitPrice: null, lineTotal: null, available: null, currency: null });
      continue;
    }
    const priced = await checkPrice({ customerId: session.customerId, productId: product._id, qty: line.qty, locationId: branch, channel: B2B_CHANNEL });
    const tracked = product.trackStock && product.kind === "stock";
    const available = tracked ? (free.get(product._id) ?? 0) : null;
    const short = available !== null && line.qty > available;
    rows.push({
      row: line.row,
      sku: product.sku ?? line.sku,
      qty: line.qty,
      check: short ? "short" : "ready",
      productId: product._id,
      name: product.name,
      imageUrl: product.images?.[0] ?? null,
      unitPrice: priced.price,
      lineTotal: Math.round(priced.price * line.qty * 10_000) / 10_000,
      available,
      currency: priced.currency,
    });
  }
  // Lines that need a look come first.
  rows.sort((a, b) => Number(a.check === "ready") - Number(b.check === "ready") || a.row - b.row);
  const ready = rows.filter((row) => row.check === "ready" || row.check === "short").length;
  return { rows, errors: parsed.errors, ready, needLook: rows.filter((row) => row.check === "not_found" || row.check === "rounded").length + parsed.errors.length };
}
