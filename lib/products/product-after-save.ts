import "server-only";

import { inArray } from "drizzle-orm";
import { auditCreate, auditDelete, auditUpdate, type AuditContext } from "@/lib/audit";
import { syncBrandProductCounts } from "@/lib/catalog/brands";
import { syncCategoryProductCounts } from "@/lib/catalog/category-tree";
import { db } from "@/lib/pg/client";
import { products, productVariants } from "@/lib/pg/schema";
import { refreshPercentOffCombos } from "@/lib/products/combo-store";
import type { ProductComboRecord } from "@/lib/products/product-record";

/**
 * What a product save does once the product is written — the editor, the
 * quick edit and the import alike, so a price changed from the list leaves
 * the catalogue exactly as the same change made in the editor does.
 * main-app's runProductAfterSave without the storefront (collections, boosts,
 * pre-order waitlists, the Meta catalog, the page cache).
 *
 * The derived fields themselves (price range, lookup codes, SKUs, barcodes)
 * are written in the save itself (lib/products/product-normalize.ts), never
 * left for later. What is left here:
 * 1. the old and new category's and brand's product counts;
 * 2. the Activity Log's row (identity and price, not the whole document; a
 *    combo's price mode and parts too);
 * 3. the price of every percent-off combo holding the product, worked out
 *    again from its parts' prices (docs/COMBO_PLAN.md §4.2).
 */

export type ProductSaveSide = Record<string, unknown> & {
  name?: unknown;
  categoryId?: unknown;
  brandId?: unknown;
  combo?: unknown;
};

function idOf(value: unknown): string | null {
  if (!value) return null;
  return String((value as { _id?: unknown })._id ?? value);
}

const comboOf = (side: ProductSaveSide | null | undefined) => side?.combo as ProductComboRecord | undefined;

/**
 * A combo's parts as a log row names them ("Rice × 5", "Oil / 2 L × 1"), by
 * `productId:variantId`; a part no longer found keeps its id.
 */
export function comboPartLabels(combo: ProductComboRecord, names: ReadonlyMap<string, string>): string[] {
  return combo.items.map((item) => {
    const name = names.get(`${item.productId}:${item.variantId ?? ""}`) ?? `${item.productId}${item.variantId ? `/${item.variantId}` : ""}`;
    return `${name} × ${item.qty}`;
  });
}

/** The names of the parts the two sides' combos hold, for their log labels. */
async function comboPartNames(sides: ReadonlyArray<ProductSaveSide | null | undefined>): Promise<Map<string, string>> {
  const items = sides.flatMap((side) => comboOf(side)?.items ?? []);
  const names = new Map<string, string>();
  if (items.length === 0) return names;
  const productIds = [...new Set(items.map((item) => item.productId))];
  const variantIds = [...new Set(items.map((item) => item.variantId).filter((id): id is string => Boolean(id)))];
  const [productRows, variantRows] = await Promise.all([
    db.select({ _id: products._id, name: products.name }).from(products).where(inArray(products._id, productIds)),
    variantIds.length > 0
      ? db.select({ _id: productVariants._id, name: productVariants.name }).from(productVariants).where(inArray(productVariants._id, variantIds))
      : Promise.resolve([]),
  ]);
  const productName = new Map(productRows.map((row) => [row._id, row.name]));
  const variantName = new Map(variantRows.map((row) => [row._id, row.name]));
  for (const item of items) {
    const base = productName.get(item.productId);
    if (!base) continue;
    const variant = item.variantId ? variantName.get(item.variantId) : undefined;
    names.set(`${item.productId}:${item.variantId ?? ""}`, variant ? `${base} / ${variant}` : base);
  }
  return names;
}

/** The few fields a log row about a product names. `partNames` labels a combo's parts (`comboPartLabels`). */
export function productAuditFields(side: ProductSaveSide | null | undefined, partNames: ReadonlyMap<string, string> = new Map()): Record<string, unknown> {
  if (!side) return {};
  const pick = ["name", "kind", "status", "sku", "barcode", "price", "comparePrice", "cost", "categoryId", "brandId", "unitId", "taxGroupId", "chargeTax", "trackStock", "allowNegative", "trackBatches", "shelfLifeDays", "expiryAlertDays", "reorderLevel"];
  const out: Record<string, unknown> = {};
  for (const key of pick) {
    if (side[key] !== undefined) out[key] = side[key] === null ? null : typeof side[key] === "object" ? String(side[key]) : side[key];
  }
  if (Array.isArray(side.variants)) {
    out.variants = (side.variants as Array<Record<string, unknown>>).map((variant) => ({
      name: variant.name,
      sku: variant.sku,
      barcode: variant.barcode,
      price: variant.price,
      cost: variant.cost,
    }));
  }
  const combo = comboOf(side);
  if (combo) {
    out.comboPriceMode = combo.priceMode;
    out.comboPercentOff = combo.percentOff ?? null;
    out.comboItems = comboPartLabels(combo, partNames);
  }
  return out;
}

export async function runProductAfterSave(input: {
  productId: string;
  /** null on create. */
  before: ProductSaveSide | null;
  /** null on delete. */
  after: ProductSaveSide | null;
  audit: AuditContext;
}): Promise<void> {
  const { productId, before, after, audit } = input;

  await syncCategoryProductCounts([idOf(before?.categoryId), idOf(after?.categoryId)]);
  await syncBrandProductCounts([idOf(before?.brandId), idOf(after?.brandId)]);

  const name = String(after?.name ?? before?.name ?? "");
  const partNames = await comboPartNames([before, after]);
  if (!before && after) {
    await auditCreate(audit, "product", productId, productAuditFields(after, partNames), name);
  } else if (before && !after) {
    await auditDelete(audit, "product", productId, productAuditFields(before, partNames), name);
  } else if (before && after) {
    await auditUpdate(audit, "product", productId, productAuditFields(before, partNames), productAuditFields(after, partNames), name);
  }

  // A part's price moved, or its variants did: the percent-off combos holding it follow.
  if (before && after && after.kind !== "combo") await refreshPercentOffCombos([productId]);
}
