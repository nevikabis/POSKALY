import { parseScaleBarcode, scaleCodeKey } from "@/lib/barcode/scale-barcode";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import type { PromotionDefinition } from "@/lib/marketing/promotions/promotion-rules";
import { POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import type { POSProduct, POSSerial } from "@/lib/pos/pos-types";
import { productAllowsOversell } from "@/lib/products/stock-policy";
import type { ScaleBarcodeMode, ScaleBarcodeSettings } from "@/lib/settings/sections/pos";

/**
 * The register's product filter, evaluated locally (main-app's
 * lib/pos/offline-catalog.ts). When the counter loses its connection the grid
 * must keep answering the same questions `GET /api/pos/products` answers —
 * search, category, stock status — against the snapshot. Mirrors the server's
 * query field for field.
 *
 * The needle is the RAW search, deliberately not `sanitizeSearchString`'d:
 * that helper escapes regex metacharacters for a `$regex`, and an escaped
 * `\(Large\)` passed to `includes()` matches nothing.
 */
export type POSStockStatusFilter = "all" | "in_stock" | "out_of_stock";

interface OfflineCatalogFilter {
  search?: string;
  categoryId?: string;
  stockStatus?: POSStockStatusFilter;
  limit?: number;
}

function matchesSearch(product: POSProduct, rawSearch: string): boolean {
  const search = rawSearch.trim();
  if (!search) return true;
  const needle = search.toLowerCase();
  const exact = normalizeLookupCode(search);
  if (product.name?.toLowerCase().includes(needle)) return true;
  if (product.sku?.toLowerCase().includes(needle)) return true;
  if (product.barcode && normalizeLookupCode(product.barcode) === exact) return true;
  for (const variant of product.variants || []) {
    if (variant.sku?.toLowerCase().includes(needle)) return true;
    if (variant.barcode && normalizeLookupCode(variant.barcode) === exact) return true;
  }
  // Posmic BT T1 Pharmacy (D-757): a pharmacy's medicine by a generic it holds, as the server matches it.
  if (product.medicine?.generics.some((generic) => generic.toLowerCase().includes(needle))) return true;
  if (offlineSerialOf(product, search)) return true;
  return false;
}

/** CRM 2 P36: the unit of this product a scanned serial (IMEI, either of a phone's two) names, from the snapshot. */
function offlineSerialOf(product: POSProduct, code: string): POSSerial | null {
  if (!product.serials?.length) return null;
  const serial = normalizeSerial(code);
  if (!serial) return null;
  return product.serials.find((unit) => unit.serial === serial || unit.serial2 === serial) ?? null;
}

/**
 * CRM 2 P36: the product and unit a scanned serial names, offline: the till
 * adds the item with that serial on its line. Null when no unit on the
 * branch's shelf has it.
 */
export function findOfflineSerial(products: readonly POSProduct[], code: string): { product: POSProduct; variantId: string | null; serial: string } | null {
  for (const product of products) {
    const unit = offlineSerialOf(product, code);
    if (unit) return { product, variantId: unit.variantId ?? null, serial: unit.serial };
  }
  return null;
}

/**
 * CRM 2 P39: the automatic offers the till works out itself, offline too
 * (`applyPromotions`, lib/marketing/promotions/apply-promotions.ts): those on
 * and not ended at the till's branch, their dates as ISO strings, and the
 * categories (its own and those above it) and brand of every product an
 * offer's categories or brands take in (a cart line carries neither; a product
 * not listed is in none of them). Absent while Settings → Marketing →
 * Promotions is off.
 */
export interface POSPromotionsCatalog {
  promotions: PromotionDefinition[];
  items: Record<string, PromotionItemFacts>;
  /** The business's time zone (Settings → General): an offer's days and hours are read in it. */
  timeZone?: string;
}

/** A product as an offer's categories and brands read it. */
export interface PromotionItemFacts {
  categoryIds: string[];
  brandId: string | null;
}

export function isPOSProductSellable(product: POSProduct): boolean {
  // A combo keeps no stock: its parts' shelves say whether one can be made (docs/COMBO_PLAN.md §4.5).
  if (product.combo) return product.combo.canMake === null || product.combo.canMake > 0;
  if (productAllowsOversell(product)) return true;
  return product.stock > 0;
}

export function matchesPOSStockStatus(product: POSProduct, status: POSStockStatusFilter): boolean {
  if (status === "all") return true;
  const sellable = isPOSProductSellable(product);
  return status === "in_stock" ? sellable : !sellable;
}

export function filterOfflineProducts(
  products: POSProduct[],
  { search = "", categoryId = "", stockStatus = "all", limit = POS_PRODUCT_PAGE_SIZE }: OfflineCatalogFilter = {},
): POSProduct[] {
  const matched: POSProduct[] = [];
  for (const product of products) {
    if (categoryId && product.categoryId !== categoryId) continue;
    if (!matchesSearch(product, search)) continue;
    if (!matchesPOSStockStatus(product, stockStatus)) continue;
    matched.push(product);
    if (matched.length >= limit) break;
  }
  return matched;
}

/**
 * CRM 2 P44 (X1-F): a scanned code read as a scale label, and the item its
 * code names among `products` (lib/barcode/scale-barcode.ts). The till runs it
 * on the snapshot when the server cannot be reached, and /api/pos/barcode on
 * the branch's products with that code, so both answer alike. `not_scale`
 * (the settings are off, or the code is no label) leaves the code to the
 * ordinary lookup. An item with variants takes no scale code.
 */
export type ScaleLabelMatch =
  | { status: "not_scale" }
  | { status: "bad_check_digit" }
  | { status: "no_item"; itemCode: string }
  | { status: "matched"; product: POSProduct; itemCode: string; mode: ScaleBarcodeMode; value: number };

export function findScaleLabelProduct(products: readonly POSProduct[], code: string, settings: ScaleBarcodeSettings | undefined): ScaleLabelMatch {
  if (!settings) return { status: "not_scale" };
  const reading = parseScaleBarcode(code, settings);
  if (reading.status !== "read") return reading;
  const key = scaleCodeKey(reading.itemCode);
  const product = products.find((row) => row.scaleCode !== undefined && scaleCodeKey(row.scaleCode) === key && row.variants.length === 0);
  if (!product) return { status: "no_item", itemCode: reading.itemCode };
  return { status: "matched", product, itemCode: reading.itemCode, mode: reading.mode, value: reading.value };
}
