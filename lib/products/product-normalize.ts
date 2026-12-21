import { generateBarcode, generateSku } from "@/lib/products/codes";
import {
  assignProductLookupCodes,
  findDuplicateBarcodeCodes,
} from "@/lib/products/barcode-normalization";
import { kindHoldsStock, kindIsTaxable } from "@/lib/products/product-kinds";

/**
 * The fields a product save derives from what the form sent, as one pure
 * function: the model's validate hook runs it on create, and the product
 * service runs it on the merged document before an update's `$set` — main-app
 * learned the hard way that `findOneAndUpdate` never runs a validate hook, so
 * every derived field it kept only there drifted on edit.
 *
 * In this order:
 * 1. the kind's policy (a service or gift card tracks no stock; a gift card
 *    is never taxed; a combo keeps no stock, tax, points or prices of its
 *    own, its parts do; only a combo keeps `combo`);
 * 2. a SKU from the name when none is given;
 * 3. an internal EAN-13 for a product without variants, and for each variant,
 *    that has no barcode (never one already used in this product);
 * 4. `images` from `media` (image entries, by position) — the till's
 *    pictures;
 * 5. each variant's name from its option values, its SKU from the product's,
 *    its picture from its `mediaId`;
 * 6. the price range (and `price` = the cheapest variant, `comparePrice` =
 *    the highest compare-at) — what the list prints;
 * 7. the normalised lookup codes the scanner and the registry match on.
 *
 * Stock caches are never touched here: they belong to the stock ledger.
 * Returns the duplicate barcodes inside this one product (the caller refuses
 * the save when there are any).
 */

type Loose = Record<string, unknown>;

export interface NormalizableProduct extends Loose {
  name?: unknown;
  kind?: unknown;
  sku?: unknown;
  barcode?: unknown;
  barcodeFormat?: unknown;
  barcodeSource?: unknown;
  price?: unknown;
  comparePrice?: unknown;
  trackStock?: unknown;
  chargeTax?: unknown;
  taxGroupId?: unknown;
  media?: unknown;
  images?: unknown;
  variants?: Loose[];
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isMoney(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function optionValueText(entry: unknown): string {
  if (typeof entry === "string") return entry;
  const value = (entry as { value?: unknown } | null)?.value;
  return typeof value === "string" ? value : "";
}

export function normalizeProductDocument(doc: NormalizableProduct): { duplicateBarcodes: string[] } {
  // 1. The kind's policy.
  if (!kindHoldsStock(doc.kind)) doc.trackStock = false;
  if (!kindIsTaxable(doc.kind)) {
    doc.chargeTax = false;
    doc.taxGroupId = null;
  }
  if (doc.kind === "combo") normalizeCombo(doc);
  else delete doc.combo;
  // A shelf life turns a batch's made day into its expiry: only an item kept by batch has one.
  // So does its own expiry alert.
  if (doc.trackBatches !== true) {
    delete doc.shelfLifeDays;
    delete doc.expiryAlertDays;
  }

  // 2. A SKU from the name.
  const name = hasText(doc.name) ? doc.name.trim() : "";
  if (name) doc.name = name;
  if (!hasText(doc.sku) && name) doc.sku = generateSku(name);

  // 3. Barcodes, never one this product already holds.
  const variants = Array.isArray(doc.variants) ? doc.variants : [];
  const hasVariants = variants.length > 0;
  const used = new Set<string>();
  if (hasText(doc.barcode)) used.add(doc.barcode.trim());
  for (const variant of variants) {
    if (hasText(variant.barcode)) used.add(variant.barcode.trim());
  }
  if (!hasVariants && !hasText(doc.barcode)) {
    const barcode = generateBarcode(used);
    doc.barcode = barcode;
    doc.barcodeFormat = "ean13";
    doc.barcodeSource = "internal";
    used.add(barcode);
  }

  // 4. The till's pictures, from the media list.
  const media = Array.isArray(doc.media) ? (doc.media as Loose[]) : [];
  doc.images = [...media]
    .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))
    .filter((entry) => (entry.type || "image") === "image" && hasText(entry.url))
    .map((entry) => String(entry.url));

  // 5. Each variant's name, SKU, barcode and picture.
  for (const variant of variants) {
    const optionValues = Array.isArray(variant.optionValues) ? variant.optionValues : [];
    if (!hasText(variant.name) && optionValues.length > 0) {
      variant.name = optionValues.map(optionValueText).filter(Boolean).join(" / ");
    }
    if (!hasText(variant.sku) && hasText(doc.sku)) {
      const suffix = optionValues
        .map(optionValueText)
        .join("-")
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
      variant.sku = suffix ? `${doc.sku}-${suffix}` : doc.sku;
    }
    if (!hasText(variant.barcode)) {
      const barcode = generateBarcode(used);
      variant.barcode = barcode;
      variant.barcodeFormat = "ean13";
      variant.barcodeSource = "internal";
      used.add(barcode);
    }
    if (hasText(variant.mediaId) && !hasText(variant.image)) {
      const match = media.find((entry) => String(entry._id) === variant.mediaId);
      if (match && hasText(match.url)) variant.image = match.url;
    }
  }

  // 6. The price range the list prints.
  if (hasVariants) {
    const prices = variants.map((variant) => variant.price).filter(isMoney);
    if (prices.length > 0) {
      doc.price = Math.min(...prices);
      doc.priceRange = { min: Math.min(...prices), max: Math.max(...prices) };
    }
    const compares = variants
      .map((variant) => variant.comparePrice)
      .filter((value): value is number => isMoney(value) && value > 0);
    doc.comparePrice = compares.length > 0 ? Math.max(...compares) : undefined;
  } else if (isMoney(doc.price)) {
    doc.priceRange = { min: doc.price, max: doc.price };
  } else {
    doc.priceRange = undefined;
  }

  // 7. The codes the scanner and the registry match on.
  assignProductLookupCodes(doc as Loose & { variants?: Loose[] });
  return { duplicateBarcodes: findDuplicateBarcodeCodes(doc as Loose & { variants?: Loose[] }) };
}

/**
 * A combo's own fields (docs/COMBO_PLAN.md P1, P6, P8): its stock, tax,
 * points and cost are its parts', so it keeps none of its own; it is sold in
 * whole combos (no unit), at its one price (no variants, no branch or group
 * prices, no compare-at: the parts' total is what it is compared with).
 */
function normalizeCombo(doc: NormalizableProduct): void {
  doc.trackStock = false;
  doc.allowNegative = false;
  doc.trackBatches = false;
  doc.trackSerials = false;
  doc.chargeTax = true;
  doc.taxGroupId = null;
  doc.unitId = null;
  doc.defaultSupplierId = null;
  for (const field of ["loyaltyEarnPercent", "reorderLevel", "cost", "comparePrice", "shelfLifeDays", "expiryAlertDays"]) delete doc[field];
  doc.options = [];
  doc.variants = [];
  doc.branchPrices = [];
  doc.groupPrices = [];
}
