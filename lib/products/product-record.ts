import "server-only";

import { asc, inArray } from "drizzle-orm";
import type { BarcodeFormat, BarcodeSource } from "@/lib/barcode/standards";
import { withoutNulls } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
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
import type { Executor } from "@/lib/pg/transaction";
import type { ProductKind, ProductStatus } from "@/lib/products/product-kinds";
import type { ComboPriceMode } from "@/lib/sales/combo-pricing";

/**
 * A product as the catalogue reads it: its `products` row with its variants,
 * its branches and its branch and customer-group prices gathered back into
 * one plain object — the document MongoDB's lean read gave, with ids as
 * strings and a field never set left out rather than null. The other modules
 * sell, buy, count and move what this describes (lib/products/product-read.ts),
 * so it keeps the shape they read.
 *
 * Child rows come back in their `position` order: the order they were saved in.
 */

/** One variant (`product_variants`): it keeps its id, which sales, stock levels and the barcode registry name. */
export interface ProductVariantRecord {
  _id: string;
  name: string;
  sku?: string;
  skuNormalized?: string;
  barcode?: string;
  barcodeNormalized?: string;
  barcodeFormat?: BarcodeFormat;
  barcodeSource?: BarcodeSource;
  price: number;
  comparePrice?: number;
  /** Absent = unknown; the product's cost is the fallback. */
  cost?: number;
  /** Cache: on hand across branches. The stock ledger writes it. */
  stock: number;
  optionValues: VariantOptionValueJson[];
  image?: string;
  mediaId?: string;
  /** Reorder point for this variant; absent falls back to the product's. */
  reorderLevel?: number;
}

/** A branch's own price (lib/products/branch-catalog.ts). */
export interface ProductBranchPriceRecord {
  locationId: string;
  /** Null: the product itself, and every variant without an entry of its own. */
  variantId: string | null;
  price: number;
  comparePrice?: number;
}

/** A customer group's own price (lib/customers/group-pricing.ts). */
export interface ProductGroupPriceRecord {
  groupId: string;
  /** Null: the product itself, and every variant without an entry of its own. */
  variantId: string | null;
  price: number;
}

/** One part of a combo (`product_combo_items`): so much of a product, or of one of its variants. */
export interface ProductComboItemRecord {
  productId: string;
  /** Null for a product without variants. */
  variantId: string | null;
  /** Units in one combo, in the part's unit. */
  qty: number;
}

/** A combo's settings and parts (`product_combos`, docs/COMBO_PLAN.md §4.2). */
export interface ProductComboRecord {
  priceMode: ComboPriceMode;
  /** `percent_off` only. */
  percentOff?: number;
  items: ProductComboItemRecord[];
}

export interface ProductRecord {
  _id: string;
  name: string;
  kind: ProductKind;
  status: ProductStatus;
  description?: string;
  /** Internal notes; never printed. */
  notes?: string;
  /** The pack size the till shows ("12 fl oz"); absent, the till reads it off the name. */
  size?: string;
  sku?: string;
  skuNormalized?: string;
  barcode?: string;
  barcodeNormalized?: string;
  barcodeFormat?: BarcodeFormat;
  barcodeSource?: BarcodeSource;
  categoryId: string | null;
  brandId: string | null;
  /** Null = whole pieces (0 decimals). */
  unitId: string | null;
  /** The product's tax class. Null inherits: category chain → branch → business. */
  taxGroupId: string | null;
  /** The share of its price that comes back as loyalty points, in %. Absent inherits (lib/loyalty/earn-rates.ts). */
  loyaltyEarnPercent?: number;
  chargeTax: boolean;
  trackStock: boolean;
  /** True: this otherwise sellable product is not exposed to a public kiosk. */
  hideOnKiosk: boolean;
  allowNegative: boolean;
  trackBatches: boolean;
  /** Days a batch keeps from the day it was made (lib/inventory/batch-number.ts); absent: none. */
  shelfLifeDays?: number;
  /** Days before a batch's expiry its alert starts; absent: Settings → Notifications' days. */
  expiryAlertDays?: number;
  /** CRM 2 P34: each unit keeps its serial number (lib/inventory/serials.ts). */
  trackSerials?: boolean;
  warrantyMonths?: number;
  /** BT port wave 4: offered on installments (the electronics_installments type). */
  installmentEligible?: boolean;
  // --- rst-t2 ---
  notForSale?: boolean;
  allergens?: string[];
  dietary?: string[];
  allergenNote?: string;
  prepInstructions?: string;
  // --- end rst-t2 ---
  reorderLevel?: number;
  defaultSupplierId: string | null;
  price: number;
  comparePrice?: number;
  /** Absent = unknown, never 0 (lib/products/item-cost.ts). */
  cost?: number;
  priceRange?: { min: number; max: number };
  /** The branches it is sold at; empty sells it at every branch. */
  availableAt: string[];
  branchPrices: ProductBranchPriceRecord[];
  groupPrices: ProductGroupPriceRecord[];
  options: OptionJson[];
  variants: ProductVariantRecord[];
  media: ProductMediaJson[];
  /** Derived from `media`: the image URLs, in order. */
  images: string[];
  tags: string[];
  /** Ids in other systems (an online store, a previous POS), by system name. */
  externalIds?: Record<string, string>;
  /** Cache: on hand across branches and variants. The stock ledger writes it. */
  stock: number;
  /** CRM 2 P43: the item's code inside a scale's label barcode (lib/barcode/scale-barcode.ts); absent: none. */
  scaleCode?: string;
  /** A combo's settings and parts; only on a `combo`. */
  combo?: ProductComboRecord;
  createdAt: Date;
  updatedAt: Date;
}

type ProductRow = typeof products.$inferSelect;
type VariantRow = typeof productVariants.$inferSelect;
type BranchPriceRow = typeof productBranchPrices.$inferSelect;
type GroupPriceRow = typeof productGroupPrices.$inferSelect;

function variantRecord(row: VariantRow): ProductVariantRecord {
  const { productId: _productId, position: _position, ...variant } = withoutNulls(row);
  return variant;
}

function branchPriceRecord(row: BranchPriceRow): ProductBranchPriceRecord {
  return {
    locationId: row.locationId,
    variantId: row.variantId ?? null,
    price: row.price,
    ...(row.comparePrice !== null ? { comparePrice: row.comparePrice } : {}),
  };
}

function groupPriceRecord(row: GroupPriceRow): ProductGroupPriceRecord {
  return { groupId: row.groupId, variantId: row.variantId ?? null, price: row.price };
}

function productRecord(
  row: ProductRow,
  children: {
    variants: ProductVariantRecord[];
    availableAt: string[];
    branchPrices: ProductBranchPriceRecord[];
    groupPrices: ProductGroupPriceRecord[];
    combo?: ProductComboRecord;
  },
): ProductRecord {
  const { priceRangeMin, priceRangeMax, externalIds, ...rest } = withoutNulls(row);
  return {
    ...rest,
    // These five were stored as null when unset, not left out.
    categoryId: row.categoryId ?? null,
    brandId: row.brandId ?? null,
    unitId: row.unitId ?? null,
    taxGroupId: row.taxGroupId ?? null,
    defaultSupplierId: row.defaultSupplierId ?? null,
    ...(priceRangeMin !== undefined && priceRangeMax !== undefined ? { priceRange: { min: priceRangeMin, max: priceRangeMax } } : {}),
    ...(externalIds ? { externalIds } : {}),
    ...children,
  };
}

const byPosition = <T extends { productId: string; position: number }>(rows: T[]) => {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.productId, [...(grouped.get(row.productId) ?? []), row]);
  for (const list of grouped.values()) list.sort((a, b) => a.position - b.position);
  return grouped;
};

/**
 * The products with these ids, each with its child rows (five queries
 * however many products, two more when a combo is among them). An id with
 * no product is left out; the order is not the ids'.
 */
export async function loadProducts(ids: readonly string[], executor: Executor = db): Promise<ProductRecord[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await executor.select().from(products).where(inArray(products._id, unique)).orderBy(asc(products._id));
  if (rows.length === 0) return [];
  const found = rows.map((row) => row._id);
  const reads = [
    () => executor.select().from(productVariants).where(inArray(productVariants.productId, found)),
    () => executor.select().from(productAvailableAt).where(inArray(productAvailableAt.productId, found)),
    () => executor.select().from(productBranchPrices).where(inArray(productBranchPrices.productId, found)),
    () => executor.select().from(productGroupPrices).where(inArray(productGroupPrices.productId, found)),
  ] as const;
  // Side by side on the pool; one after another in a transaction, whose one connection runs a query at a time.
  const [variants, availableAt, branchPrices, groupPrices] =
    executor === db
      ? await Promise.all([reads[0](), reads[1](), reads[2](), reads[3]()])
      : [await reads[0](), await reads[1](), await reads[2](), await reads[3]()];
  const variantsOf = byPosition(variants);
  const branchesOf = byPosition(availableAt);
  const branchPricesOf = byPosition(branchPrices);
  const groupPricesOf = byPosition(groupPrices);
  // A combo's settings and parts: two more queries, only when a combo was read.
  const combos = await loadComboRecords(
    rows.filter((row) => row.kind === "combo").map((row) => row._id),
    executor,
  );
  return rows.map((row) => {
    const combo = combos.get(row._id);
    return productRecord(row, {
      variants: (variantsOf.get(row._id) ?? []).map(variantRecord),
      availableAt: (branchesOf.get(row._id) ?? []).map((entry) => entry.locationId),
      branchPrices: (branchPricesOf.get(row._id) ?? []).map(branchPriceRecord),
      groupPrices: (groupPricesOf.get(row._id) ?? []).map(groupPriceRecord),
      ...(combo ? { combo } : {}),
    });
  });
}

/** The settings and parts of the combos with these ids, the parts in their order. */
async function loadComboRecords(ids: readonly string[], executor: Executor): Promise<Map<string, ProductComboRecord>> {
  if (ids.length === 0) return new Map();
  const settings = await executor.select().from(productCombos).where(inArray(productCombos.productId, [...ids]));
  const items = await executor
    .select()
    .from(productComboItems)
    .where(inArray(productComboItems.comboProductId, [...ids]))
    .orderBy(asc(productComboItems.comboProductId), asc(productComboItems.position));
  const out = new Map<string, ProductComboRecord>();
  for (const row of settings) {
    out.set(row.productId, {
      priceMode: row.priceMode,
      ...(row.percentOff !== null ? { percentOff: row.percentOff } : {}),
      items: [],
    });
  }
  for (const item of items) {
    out.get(item.comboProductId)?.items.push({ productId: item.productId, variantId: item.variantId ?? null, qty: item.qty });
  }
  return out;
}

/** One product with its child rows, or null when there is none. */
export async function loadProduct(id: string, executor: Executor = db): Promise<ProductRecord | null> {
  return (await loadProducts([id], executor))[0] ?? null;
}
