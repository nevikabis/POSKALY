import { and, asc, eq, inArray, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { priceListItems, priceLists, products, productVariants } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { assertFieldsUnlocked } from "@/lib/port-shims/later-waves";
import { isValidId } from "@/lib/ids";
import { currencyMinorUnitExponent } from "@/lib/intl/money";
import { savePriceListItems, type PriceListItemInput } from "@/lib/price-lists/price-list-store";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { floorsFor, priceFloorOn } from "./price-floors";
import { bulkChangeProblems, changedPrice, PRICE_EPSILON, type BulkChange, type Rounding } from "./price-rules";

/**
 * BT A shared (D-774; 00-shared "Price floor ও bulk price change"): a catalogue-wide price change, previewed first.
 *
 * Which items: the active products of a category, a brand or a default supplier (at least one said; all said must hold),
 * each product's variants with it. What price: the shelf price (products and variants), or a price list's first tier
 * (its other tiers kept; an item not on the list starts from its shelf price). The change: a percent, an amount or a set
 * price, rounded (`price-rules.ts`). The preview lists every row before and after, marks those that would fall under
 * their minimum price (while the price floor is on) and changes nothing.
 *
 * Applying it writes the same rows: shelf prices in one transaction behind head office's "Base price" lock, a list's
 * through the list's own writer (`savePriceListItems`: its lock, its checks, its audit). A row under its floor is left as
 * it is and counted (`skippedBelowFloor`). One audit row (BULK_ACTION) says what was changed and how.
 */

export const BULK_PRICE_LIMIT = 1000;
export const BULK_TARGETS = ["shelf", "price_list"] as const;
export type BulkTarget = (typeof BULK_TARGETS)[number];

export interface BulkPriceInput {
  target: BulkTarget;
  priceListId?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  supplierId?: string | null;
  change: BulkChange;
  rounding?: Rounding;
  /** Variants move with their product (default true). */
  includeVariants?: boolean;
}

export interface BulkPriceRow {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  before: number;
  after: number;
  /** The product's every-branch floor, when the price floor is on and it has one. */
  floor: number | null;
  belowFloor: boolean;
}

export interface BulkPricePreview {
  target: BulkTarget;
  priceListId: string | null;
  currency: string;
  rows: BulkPriceRow[];
  /** Rows whose price would change. */
  changing: number;
  belowFloor: number;
  /** More items matched than one change takes (`BULK_PRICE_LIMIT`): narrow the choice. */
  truncated: boolean;
}

export interface BulkPriceActor {
  userId: string | null;
  audit: AuditContext;
}

const idOrNull = (value: string | null | undefined, field: string, errors: Record<string, string[]>) => {
  if (!value) return null;
  if (!isValidId(value)) {
    (errors[field] ??= []).push("Unknown");
    return null;
  }
  return value.toLowerCase();
};

async function checked(input: BulkPriceInput) {
  const errors: Record<string, string[]> = {};
  if (!BULK_TARGETS.includes(input.target)) (errors.target ??= []).push(`One of ${BULK_TARGETS.join(", ")}`);
  const categoryId = idOrNull(input.categoryId, "categoryId", errors);
  const brandId = idOrNull(input.brandId, "brandId", errors);
  const supplierId = idOrNull(input.supplierId, "supplierId", errors);
  if (!categoryId && !brandId && !supplierId && !errors.categoryId && !errors.brandId && !errors.supplierId) (errors.categoryId ??= []).push("Choose a category, a brand or a supplier");
  const priceListId = input.target === "price_list" ? idOrNull(input.priceListId, "priceListId", errors) : null;
  if (input.target === "price_list" && !priceListId && !errors.priceListId) (errors.priceListId ??= []).push("Choose a price list");
  Object.assign(errors, bulkChangeProblems(input.change, input.rounding ?? {}));
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const settings = await getSettingsLean();
  let currency = settings.general?.defaultCurrency || "USD";
  if (priceListId) {
    const [list] = await db.select({ id: priceLists._id, currency: priceLists.currency }).from(priceLists).where(eq(priceLists._id, priceListId)).limit(1);
    if (!list) throw new NotFoundError("Price list");
    currency = list.currency;
  }
  return { categoryId, brandId, supplierId, priceListId, currency, includeVariants: input.includeVariants !== false };
}

/** The rows a change would write, before and after; nothing is written. */
export async function previewBulkPrice(input: BulkPriceInput): Promise<BulkPricePreview> {
  const scope = await checked(input);
  const where: SQL[] = [eq(products.status, "active")];
  if (scope.categoryId) where.push(eq(products.categoryId, scope.categoryId));
  if (scope.brandId) where.push(eq(products.brandId, scope.brandId));
  if (scope.supplierId) where.push(eq(products.defaultSupplierId, scope.supplierId));
  const found = await db
    .select({ id: products._id, name: products.name, sku: products.sku, price: products.price, kind: products.kind })
    .from(products)
    .where(and(...where))
    .orderBy(asc(products.name), asc(products._id))
    .limit(BULK_PRICE_LIMIT + 1);
  const goods = found.filter((row) => row.kind !== "combo" && row.kind !== "gift_card");
  const truncatedProducts = goods.length > BULK_PRICE_LIMIT;
  const list = goods.slice(0, BULK_PRICE_LIMIT);
  const ids = list.map((row) => String(row.id));
  const variants = scope.includeVariants && ids.length
    ? await db
        .select({ id: productVariants._id, productId: productVariants.productId, name: productVariants.name, sku: productVariants.sku, price: productVariants.price })
        .from(productVariants)
        .where(inArray(productVariants.productId, ids))
        .orderBy(asc(productVariants.productId), asc(productVariants.position))
    : [];
  const listTiers = scope.priceListId && ids.length
    ? await db
        .select({ productId: priceListItems.productId, variantId: priceListItems.variantId, minQty: priceListItems.minQty, price: priceListItems.price })
        .from(priceListItems)
        .where(and(eq(priceListItems.priceListId, scope.priceListId), inArray(priceListItems.productId, ids)))
        .orderBy(asc(priceListItems.minQty))
    : [];
  const firstTier = new Map<string, number>();
  for (const tier of listTiers) {
    const key = `${tier.productId}:${tier.variantId ?? ""}`;
    if (!firstTier.has(key) && tier.price !== null) firstTier.set(key, Number(tier.price));
  }
  const floorOn = await priceFloorOn();
  const floors = floorOn ? await floorsFor(ids, null) : new Map<string, number>();
  const cents = currencyMinorUnitExponent(scope.currency);
  const rows: BulkPriceRow[] = [];
  const push = (productId: string, variantId: string | null, name: string, sku: string | null, shelf: number) => {
    const before = scope.priceListId ? (firstTier.get(`${productId}:${variantId ?? ""}`) ?? shelf) : shelf;
    const after = changedPrice(before, input.change, input.rounding ?? {}, cents);
    const floor = floors.get(productId) ?? null;
    rows.push({ productId, variantId, name, sku, before, after, floor, belowFloor: floor !== null && after + PRICE_EPSILON < floor });
  };
  const byProduct = new Map<string, typeof variants>();
  for (const variant of variants) byProduct.set(String(variant.productId), [...(byProduct.get(String(variant.productId)) ?? []), variant]);
  for (const product of list) {
    const id = String(product.id);
    const own = byProduct.get(id) ?? [];
    if (own.length === 0) push(id, null, product.name, product.sku ?? null, Number(product.price));
    else for (const variant of own) push(id, String(variant.id), `${product.name} / ${variant.name}`, variant.sku ?? null, Number(variant.price));
  }
  const truncated = truncatedProducts || rows.length > BULK_PRICE_LIMIT;
  const kept = rows.slice(0, BULK_PRICE_LIMIT);
  return {
    target: input.target,
    priceListId: scope.priceListId,
    currency: scope.currency,
    rows: kept,
    changing: kept.filter((row) => Math.abs(row.after - row.before) > PRICE_EPSILON).length,
    belowFloor: kept.filter((row) => row.belowFloor).length,
    truncated,
  };
}

/** Writes what the preview shows (the rows under their floor left as they are); one audit row. */
export async function applyBulkPrice(input: BulkPriceInput, actor: BulkPriceActor): Promise<{ changed: number; skippedBelowFloor: number; truncated: boolean }> {
  const preview = await previewBulkPrice(input);
  if (preview.truncated) throw new ValidationError({ categoryId: [`More than ${BULK_PRICE_LIMIT} items: narrow the choice`] });
  const writes = preview.rows.filter((row) => !row.belowFloor && Math.abs(row.after - row.before) > PRICE_EPSILON);
  const skippedBelowFloor = preview.rows.filter((row) => row.belowFloor).length;
  if (writes.length === 0) return { changed: 0, skippedBelowFloor, truncated: false };
  const summary = `Changed ${writes.length} price${writes.length === 1 ? "" : "s"} (${input.change.mode} ${input.change.value})${skippedBelowFloor ? `, ${skippedBelowFloor} left under their minimum` : ""}`;
  const metadata = {
    target: input.target,
    priceListId: preview.priceListId,
    filter: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, supplierId: input.supplierId ?? null },
    change: input.change,
    rounding: input.rounding ?? null,
    rows: writes.map((row) => ({ productId: row.productId, variantId: row.variantId, before: row.before, after: row.after })),
  };

  if (input.target === "price_list" && preview.priceListId) {
    // The list's own writer: an item's tiers are sent whole, the first tier moved and the others kept.
    const ids = [...new Set(writes.map((row) => row.productId))];
    const tiers = await db
      .select({ productId: priceListItems.productId, variantId: priceListItems.variantId, minQty: priceListItems.minQty, price: priceListItems.price, percentOff: priceListItems.percentOff })
      .from(priceListItems)
      .where(and(eq(priceListItems.priceListId, preview.priceListId), inArray(priceListItems.productId, ids)))
      .orderBy(asc(priceListItems.minQty));
    const items: PriceListItemInput[] = writes.map((row) => {
      const own = tiers.filter((tier) => String(tier.productId) === row.productId && (tier.variantId ? String(tier.variantId) : null) === row.variantId);
      const first = own[0];
      const firstQty = first ? Number(first.minQty) : 1;
      const others = own.filter((tier) => Number(tier.minQty) !== firstQty).map((tier) => ({ minQty: Number(tier.minQty), price: tier.price === null ? null : Number(tier.price), percentOff: tier.percentOff === null ? null : Number(tier.percentOff) }));
      return { productId: row.productId, variantId: row.variantId, tiers: [{ minQty: firstQty, price: row.after }, ...others] };
    });
    await savePriceListItems(preview.priceListId, { items }, actor);
    await audit(actor.audit, { action: "BULK_ACTION", resource: "priceList", resourceId: preview.priceListId, changes: { summary }, metadata });
    return { changed: writes.length, skippedBelowFloor, truncated: false };
  }

  await assertFieldsUnlocked(["product.base_price"], actor.userId);
  await withTransaction("prices.bulk", async (tx) => {
    const now = new Date();
    for (const row of writes) {
      const price = Number(row.after.toFixed(4));
      if (row.variantId) {
        await tx.update(productVariants).set({ price }).where(and(eq(productVariants._id, row.variantId), eq(productVariants.productId, row.productId)));
      } else {
        await tx.update(products).set({ price, updatedAt: now }).where(eq(products._id, row.productId));
      }
    }
    await audit(actor.audit, { action: "BULK_ACTION", resource: "product", changes: { summary }, metadata }, { tx });
  });
  return { changed: writes.length, skippedBelowFloor, truncated: false };
}

