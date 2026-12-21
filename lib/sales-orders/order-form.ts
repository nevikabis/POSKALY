import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { likeContains } from "@/lib/api/validate";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { readStockProducts } from "@/lib/inventory/stock-db";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { productTracksStock } from "@/lib/products/stock-policy";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { quoteSaleTotal } from "./order-quote";
import { getDb } from "@/lib/pg/client";
import { customers, locations, productUnits, productVariants, products, users as staff, stockLevels, units } from "@/lib/pg/schema";
import { overCreditBy, holdOf, roundQty } from "./order-rules";
import { assertScope, type SalesOrderActor } from "./order-support";
import { itemKey } from "./order-stock";
import type { SalesOrderLineInput } from "./order-store";

/**
 * CG3 W3-T9 (COM-SO2): what the order form reads: its options, a customer and product search, and a priced preview that
 * gives the totals (the server's, never the page's) and says per line what the branch can hold and what is back-ordered.
 */

type Scope = Pick<SalesOrderActor, "locationIds">;

export interface OrderFormOptions {
  currency: string;
  branches: Array<{ id: string; name: string }>;
  places: Array<{ id: string; name: string; kind: string; parentName: string | null }>;
  reps: Array<{ id: string; name: string }>;
}

export async function orderFormOptions(scope: Scope): Promise<OrderFormOptions> {
  const db = getDb();
  const settings = await getSettingsLean();
  const ids = scope.locationIds;
  const scoped = ids === undefined || ids === null ? undefined : ids.length ? inArray(locations._id, [...ids]) : sql`false`;
  const all = await db
    .select({ id: locations._id, name: locations.name, kind: sql<string>`'branch'`, parentId: sql<string | null>`null`, stocks: locations.stocksInventory })
    .from(locations)
    .where(eq(locations.isActive, true))
    .orderBy(asc(locations.name));
  const nameOf = new Map(all.map((row) => [row.id, row.name]));
  const branches = (await db.select({ id: locations._id, name: locations.name }).from(locations).where(and(eq(locations.isActive, true), sql`true`, scoped)).orderBy(locations.isDefault, asc(locations.name)));
  const reps = await db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.status, "active")).orderBy(asc(staff.name));
  return {
    currency: settings.general?.defaultCurrency ?? "USD",
    branches,
    places: all.filter((row) => row.stocks).map((row) => ({ id: row.id, name: row.name, kind: row.kind, parentName: row.parentId ? (nameOf.get(row.parentId) ?? null) : null })),
    reps,
  };
}

export interface OrderCustomerOption {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  accountRepId: string | null;
  creditLimit: number;
  balanceDue: number;
}

export async function searchOrderCustomers(query: string, limit = 15): Promise<OrderCustomerOption[]> {
  const term = query.trim();
  if (!term) return [];
  const like = likeContains(term);
  return getDb()
    .select({ id: customers._id, name: customers.name, company: customers.company, phone: customers.phone, accountRepId: customers.accountRepId, creditLimit: customers.creditLimit, balanceDue: customers.balanceDue })
    .from(customers)
    .where(and(eq(customers.isActive, true), or(ilike(customers.name, like), ilike(customers.company, like), ilike(customers.phone, like), ilike(customers.email, like))))
    .orderBy(asc(customers.name))
    .limit(Math.min(50, Math.max(1, limit)));
}

export interface OrderProductOption {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  variants: Array<{ id: string; name: string }>;
  /** BT Wholesale QA (posmic D-804): the packs the item is sold in (a carton of 24), to order in. */
  packs: Array<{ id: string; name: string; symbol: string; factor: number }>;
}

export async function searchOrderProducts(query: string, limit = 15): Promise<OrderProductOption[]> {
  const term = query.trim();
  if (!term) return [];
  const like = likeContains(term);
  const rows = await getDb()
    .select({ id: products._id, name: products.name, sku: products.sku, price: products.price })
    .from(products)
    .where(and(eq(products.status, "active"), or(ilike(products.name, like), ilike(products.sku, like), ilike(products.barcode, like))))
    .orderBy(asc(products.name))
    .limit(Math.min(50, Math.max(1, limit)));
  const variants = rows.length ? await getDb().select({ id: productVariants._id, productId: productVariants.productId, name: productVariants.name }).from(productVariants).where(inArray(productVariants.productId, rows.map((row) => row.id))).orderBy(asc(productVariants.position)) : [];
  // BT Wholesale QA (posmic D-804): the product's own packs it is sold in.
  const packs = rows.length
    ? await getDb()
        .select({ id: productUnits._id, productId: productUnits.productId, name: units.name, symbol: units.symbol, factor: productUnits.factor })
        .from(productUnits)
        .innerJoin(units, eq(units._id, productUnits.unitId))
        .where(and(inArray(productUnits.productId, rows.map((row) => row.id)), eq(productUnits.sell, true), sql`${productUnits.variantId} is null`))
        .orderBy(asc(productUnits.position))
    : [];
  return rows.map((row) => ({
    ...row,
    price: Number(row.price ?? 0),
    variants: variants.filter((variant) => variant.productId === row.id).map((variant) => ({ id: variant.id, name: variant.name })),
    packs: packs.filter((pack) => pack.productId === row.id).map((pack) => ({ id: pack.id, name: pack.name, symbol: pack.symbol, factor: Number(pack.factor) })),
  }));
}

export interface OrderPreviewInput {
  locationId: string;
  shipFromLocationId?: string | null;
  customerId: string;
  lines: readonly SalesOrderLineInput[];
}

export interface OrderPreview {
  currency: string;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  overCreditBy: number;
  lines: Array<{ unitPrice: number; amount: number; taxAmount: number; priceSource: string; stock: { tracked: boolean; available: number; willHold: number; backordered: number } }>;
}

/** Prices the lines as the order will be, and says what the ship-from place can hold of each. Writes nothing. */
export async function previewSalesOrder(input: OrderPreviewInput, actor: SalesOrderActor): Promise<OrderPreview> {
  assertScope(input.locationId, actor);
  if (!Array.isArray(input.lines) || input.lines.length === 0) throw new ValidationError({ lines: ["Add at least one item"] });
  const lines = input.lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, ...(line.packUnitId ? { packUnitId: String(line.packUnitId).toLowerCase() } : {}), qty: line.qty, ...(line.price === null || line.price === undefined ? {} : { price: line.price }), ...(line.lineDiscount ? { lineDiscount: line.lineDiscount } : {}) }));
  const [customer] = await getDb().select({ creditLimit: customers.creditLimit, balanceDue: customers.balanceDue }).from(customers).where(eq(customers._id, input.customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const quote = await quoteSaleTotal({ locationId: input.locationId, customerId: input.customerId, lines, permissions: actor.permissions });
  const db = getDb();
  const stockAt = await stockLocationOf(input.shipFromLocationId ?? input.locationId, db);
  const productRows = await readStockProducts(db, { ids: lines.map((line) => line.productId) });
  const levels = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: stockLevels.reserved })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, stockAt), inArray(stockLevels.productId, [...new Set(lines.map((line) => line.productId))])));
  const free = new Map(levels.map((level) => [itemKey(level), Math.max(0, roundQty(level.onHand - level.reserved))]));
  return {
    currency: quote.currency,
    subtotal: quote.subtotal,
    discountTotal: quote.discountTotal,
    taxTotal: quote.taxTotal,
    total: quote.total,
    overCreditBy: overCreditBy({ total: quote.total }, { creditLimit: Number(customer.creditLimit ?? 0), due: Number(customer.balanceDue ?? 0) }),
    lines: quote.lines.map((snapshot, index) => {
      const line = lines[index]!;
      const tracked = productTracksStock(productRows.get(line.productId));
      const key = itemKey({ productId: line.productId, variantId: line.variantId });
      const available = tracked ? (free.get(key) ?? 0) : 0;
      // Lines of one item share the branch's units: each takes what the lines before it left.
      // BT Wholesale QA (posmic D-804): the stock is read in the base unit (a pack's line: packs × factor, the quote's).
      const baseQty = snapshot.qty;
      const { hold, backordered } = tracked ? holdOf(baseQty, available) : { hold: baseQty, backordered: 0 };
      if (tracked) free.set(key, roundQty(available - hold));
      // A pack's line shows one pack's price.
      return { unitPrice: snapshot.pack ? Math.round(snapshot.unitPrice * snapshot.pack.factor * 10_000) / 10_000 : snapshot.unitPrice, amount: snapshot.amount, taxAmount: snapshot.taxAmount, priceSource: snapshot.priceSource, stock: { tracked, available, willHold: hold, backordered } };
    }),
  };
}
