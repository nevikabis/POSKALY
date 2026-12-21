import "server-only";

import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { BarcodeFormat, BarcodeSource } from "@/lib/barcode/standards";
import {
  productAvailableAt,
  productBranchPrices,
  productComboItems,
  productCombos,
  productGroupPrices,
  products,
  productVariants,
  type OptionJson,
  type ProductMediaJson,
  type VariantOptionValueJson,
} from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { ProductKind, ProductStatus } from "@/lib/products/product-kinds";
import type { ProductComboRecord } from "@/lib/products/product-record";

/**
 * How a product document — the plain object the product service builds,
 * cleans and checks, shaped as lib/products/product-record.ts reads it back —
 * is written: one `products` row, its variants, its branches and prices, and
 * a combo's settings and parts (lib/pg/schema/catalog.ts). Only the product service calls these, inside
 * its transaction, and never the stock caches: `stock` is the stock
 * ledger's (lib/products/product-stock-cache.ts), so a write leaves it as it
 * is and a new row starts at 0.
 *
 * A variant is updated in place, never deleted and inserted again: stock
 * levels, sales and the barcode registry point at its id.
 */

type Loose = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const ref = (value: unknown): string | null => (value === null || value === undefined || value === "" ? null : String(value));
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The `products` row's columns from the document (all but its id, its stock cache and its timestamps). */
function productColumns(doc: Loose) {
  const range = doc.priceRange as { min?: unknown; max?: unknown } | undefined;
  const min = amount(range?.min);
  const max = amount(range?.max);
  const externalIds = doc.externalIds && typeof doc.externalIds === "object" ? (doc.externalIds as Record<string, string>) : null;
  return {
    name: String(doc.name),
    kind: doc.kind as ProductKind,
    status: doc.status as ProductStatus,
    description: text(doc.description),
    notes: text(doc.notes),
    size: text(doc.size),
    sku: text(doc.sku),
    skuNormalized: text(doc.skuNormalized),
    barcode: text(doc.barcode),
    barcodeNormalized: text(doc.barcodeNormalized),
    barcodeFormat: text(doc.barcodeFormat) as BarcodeFormat | null,
    barcodeSource: text(doc.barcodeSource) as BarcodeSource | null,
    categoryId: ref(doc.categoryId),
    brandId: ref(doc.brandId),
    unitId: ref(doc.unitId),
    taxGroupId: ref(doc.taxGroupId),
    loyaltyEarnPercent: amount(doc.loyaltyEarnPercent),
    chargeTax: doc.chargeTax !== false,
    trackStock: doc.trackStock !== false,
    hideOnKiosk: doc.hideOnKiosk === true,
    allowNegative: doc.allowNegative === true,
    trackBatches: doc.trackBatches === true,
    // A whole number of days; anything else is none (the validators said why first).
    shelfLifeDays: typeof doc.shelfLifeDays === "number" && Number.isInteger(doc.shelfLifeDays) ? doc.shelfLifeDays : null,
    expiryAlertDays: typeof doc.expiryAlertDays === "number" && Number.isInteger(doc.expiryAlertDays) ? doc.expiryAlertDays : null,
    trackSerials: doc.trackSerials === true,
    warrantyMonths: amount(doc.warrantyMonths),
    installmentEligible: doc.installmentEligible === true,
    reorderLevel: amount(doc.reorderLevel),
    defaultSupplierId: ref(doc.defaultSupplierId),
    price: Number(doc.price),
    comparePrice: amount(doc.comparePrice),
    cost: amount(doc.cost),
    // Both or neither.
    priceRangeMin: min !== null && max !== null ? min : null,
    priceRangeMax: min !== null && max !== null ? max : null,
    options: list<OptionJson>(doc.options),
    media: list<ProductMediaJson>(doc.media),
    images: list<string>(doc.images),
    tags: list<string>(doc.tags),
    // An empty map is no map, as Mongoose's `minimize` stored it.
    externalIds: externalIds && Object.keys(externalIds).length > 0 ? externalIds : null,
    // CRM 2 P43 (lib/products/scale-code.ts).
    scaleCode: text(doc.scaleCode),
    // --- rst-t2 --- only when the save names them: a save that leaves them out keeps what is stored.
    ...(doc.notForSale !== undefined ? { notForSale: doc.notForSale === true } : {}),
    ...(doc.allergens !== undefined ? { allergens: list<string>(doc.allergens) } : {}),
    ...(doc.dietary !== undefined ? { dietary: list<string>(doc.dietary) } : {}),
    ...(doc.allergenNote !== undefined ? { allergenNote: text(doc.allergenNote) || null } : {}),
    ...(doc.prepInstructions !== undefined ? { prepInstructions: text(doc.prepInstructions) || null } : {}),
  };
}

/** One `product_variants` row's columns (all but its stock cache). */
function variantColumns(variant: Loose, productId: string, position: number) {
  return {
    _id: String(variant._id),
    productId,
    position,
    name: String(variant.name),
    sku: text(variant.sku),
    skuNormalized: text(variant.skuNormalized),
    barcode: text(variant.barcode),
    barcodeNormalized: text(variant.barcodeNormalized),
    barcodeFormat: text(variant.barcodeFormat) as BarcodeFormat | null,
    barcodeSource: text(variant.barcodeSource) as BarcodeSource | null,
    price: Number(variant.price),
    comparePrice: amount(variant.comparePrice),
    cost: amount(variant.cost),
    optionValues: list<VariantOptionValueJson>(variant.optionValues),
    image: text(variant.image),
    mediaId: text(variant.mediaId),
    reorderLevel: amount(variant.reorderLevel),
  };
}

/** Variant columns an update overwrites from the incoming row (`excluded`): everything but its id, product and stock. */
const VARIANT_UPDATE = {
  position: sql`excluded.position`,
  name: sql`excluded.name`,
  sku: sql`excluded.sku`,
  skuNormalized: sql`excluded.sku_normalized`,
  barcode: sql`excluded.barcode`,
  barcodeNormalized: sql`excluded.barcode_normalized`,
  barcodeFormat: sql`excluded.barcode_format`,
  barcodeSource: sql`excluded.barcode_source`,
  price: sql`excluded.price`,
  comparePrice: sql`excluded.compare_price`,
  cost: sql`excluded.cost`,
  optionValues: sql`excluded.option_values`,
  image: sql`excluded.image`,
  mediaId: sql`excluded.media_id`,
  reorderLevel: sql`excluded.reorder_level`,
};

/**
 * Writes the variants a product keeps and adds the new ones, each at its
 * place in the list. An id that is not one of this product's variants is a
 * new variant (the service has already given it an id no other product uses).
 */
async function writeVariants(tx: Tx, productId: string, variants: Loose[]): Promise<void> {
  if (variants.length === 0) return;
  await tx
    .insert(productVariants)
    .values(variants.map((variant, position) => variantColumns(variant, productId, position)))
    .onConflictDoUpdate({
      target: productVariants._id,
      set: VARIANT_UPDATE,
      // Never another product's variant, whatever id a request sent.
      setWhere: eq(productVariants.productId, sql`excluded.product_id`),
    });
}

/** The product's branches and branch and group prices, in place of the ones it had. */
async function writeLists(tx: Tx, productId: string, doc: Loose, replace: boolean): Promise<void> {
  if (replace) {
    await tx.delete(productAvailableAt).where(eq(productAvailableAt.productId, productId));
    await tx.delete(productBranchPrices).where(eq(productBranchPrices.productId, productId));
    await tx.delete(productGroupPrices).where(eq(productGroupPrices.productId, productId));
  }
  const availableAt = list<unknown>(doc.availableAt).map(String);
  if (availableAt.length > 0) {
    await tx.insert(productAvailableAt).values(availableAt.map((locationId, position) => ({ productId, locationId, position })));
  }
  const branchPrices = list<Loose>(doc.branchPrices);
  if (branchPrices.length > 0) {
    await tx.insert(productBranchPrices).values(
      branchPrices.map((entry, position) => ({
        productId,
        position,
        locationId: String(entry.locationId),
        variantId: ref(entry.variantId),
        price: Number(entry.price),
        comparePrice: amount(entry.comparePrice),
      })),
    );
  }
  const groupPrices = list<Loose>(doc.groupPrices);
  if (groupPrices.length > 0) {
    await tx.insert(productGroupPrices).values(
      groupPrices.map((entry, position) => ({
        productId,
        position,
        groupId: String(entry.groupId),
        variantId: ref(entry.variantId),
        price: Number(entry.price),
      })),
    );
  }
}

/**
 * A combo's settings and its parts in place of the ones it had (the service
 * has checked them: lib/products/combo-validation.ts). Nothing for another kind.
 */
async function writeCombo(tx: Tx, productId: string, doc: Loose, replace: boolean): Promise<void> {
  if (doc.kind !== "combo") return;
  const combo = doc.combo as ProductComboRecord | undefined;
  if (!combo) return;
  const settings = {
    priceMode: combo.priceMode,
    percentOff: combo.priceMode === "percent_off" ? amount(combo.percentOff) : null,
  };
  await tx
    .insert(productCombos)
    .values({ productId, ...settings })
    .onConflictDoUpdate({ target: productCombos.productId, set: settings });
  if (replace) await tx.delete(productComboItems).where(eq(productComboItems.comboProductId, productId));
  const items = list<ProductComboRecord["items"][number]>(combo.items);
  if (items.length > 0) {
    await tx.insert(productComboItems).values(
      items.map((item, position) => ({
        comboProductId: productId,
        position,
        productId: String(item.productId),
        variantId: ref(item.variantId),
        qty: Number(item.qty),
      })),
    );
  }
}

/** A new product's rows. Its stock caches start at 0. */
export async function insertProductRows(tx: Tx, productId: string, doc: Loose, at: Date): Promise<void> {
  await tx.insert(products).values({ _id: productId, ...productColumns(doc), createdAt: at, updatedAt: at });
  await writeVariants(tx, productId, list<Loose>(doc.variants));
  await writeLists(tx, productId, doc, false);
  await writeCombo(tx, productId, doc, false);
}

/**
 * The product's rows after an edit: the product row (its `updatedAt` moves,
 * the version an edit pins), the variants it dropped deleted, the others
 * written in place, and its lists replaced. `removedVariantIds` were checked
 * by the caller: no stock, no history. Answers whether the product was there.
 */
export async function updateProductRows(
  tx: Tx,
  productId: string,
  doc: Loose,
  removedVariantIds: readonly string[],
  at: Date,
): Promise<boolean> {
  const [updated] = await tx
    .update(products)
    .set({ ...productColumns(doc), updatedAt: at })
    .where(eq(products._id, productId))
    .returning({ _id: products._id });
  if (!updated) return false;
  if (removedVariantIds.length > 0) {
    await tx
      .delete(productVariants)
      .where(and(eq(productVariants.productId, productId), inArray(productVariants._id, [...removedVariantIds])));
  }
  await writeVariants(tx, productId, list<Loose>(doc.variants));
  await writeLists(tx, productId, doc, true);
  await writeCombo(tx, productId, doc, true);
  return true;
}

/** Of these variant ids, the ones a product other than `productId` already uses. */
export async function variantIdsTakenElsewhere(executor: Executor, productId: string | null, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await executor
    .select({ _id: productVariants._id })
    .from(productVariants)
    .where(
      and(
        inArray(productVariants._id, [...ids]),
        productId ? notInArray(productVariants.productId, [productId]) : undefined,
      ),
    );
  return new Set(rows.map((row) => row._id));
}
