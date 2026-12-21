import * as z from "zod";
import { BARCODE_FORMATS, BARCODE_SOURCES } from "@/lib/barcode/standards";
import { MAX_BRANCH_PRICES } from "@/lib/products/branch-catalog";
import { MAX_GROUP_PRICES } from "@/lib/customers/group-pricing";
import { MAX_PRODUCT_MEDIA } from "@/lib/products/media-limits";
import { MAX_COMBO_ITEMS, MAX_COMBO_PART_QTY } from "@/lib/products/combo-validation";
import { PRODUCT_KINDS, PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { COMBO_PRICE_MODES } from "@/lib/sales/combo-pricing";
import { PRODUCT_SIZE_MAX } from "@/lib/pos/product-size";
import { MAX_EXPIRY_ALERT_DAYS, MAX_SHELF_LIFE_DAYS } from "@/lib/inventory/batch-number";
import { ALLERGENS, DIETARY_FLAGS } from "@/lib/restaurant/menu-availability";

/**
 * What a product create or update may carry (the product routes and the CSV
 * import validate against these). Main-app's CreateProductSchema without the
 * storefront fields, plus the ERP's. A stock figure is never accepted: stock
 * moves only through the stock ledger.
 *
 * `null` on an optional field means "clear it": `JSON.stringify` drops
 * `undefined`, so an emptied input would otherwise never reach the update's
 * `$set` and the old value would survive (CLEARABLE_PRODUCT_FIELDS in
 * lib/products/sanitize.ts).
 */

/** The most variants one product holds, and the most options it varies by. */
export const MAX_PRODUCT_VARIANTS = 500;
export const MAX_PRODUCT_OPTIONS = 10;

const RecordId = z.string().trim().regex(/^[a-f0-9]{24}$/i, "Choose a valid entry");
const OptionalRef = RecordId.nullable().optional().or(z.literal("").transform(() => null));
const Money = z.number().finite().min(0, "Cannot be negative").max(1_000_000_000_000);
const ClearableMoney = Money.nullable().optional();
const HexColour = z.string().regex(/^#[0-9a-f]{6}$/i);
/** A branch's own price (lib/products/branch-catalog.ts): one variant, or none for every variant. */
const BranchPriceInput = z.object({
  locationId: RecordId,
  variantId: RecordId.nullable().optional(),
  price: Money,
  comparePrice: ClearableMoney,
});
/** A customer group's own price (lib/customers/group-pricing.ts): one variant, or none for every variant. */
const GroupPriceInput = z.object({
  groupId: RecordId,
  variantId: RecordId.nullable().optional(),
  price: Money,
});

const VariantOptionValue = z.union([
  z.string().max(100),
  z.object({
    optionId: z.string().max(64),
    optionName: z.string().max(100).optional(),
    valueId: z.string().max(64),
    value: z.string().max(100),
    colorCode: HexColour.optional(),
  }),
]);

export const ProductVariantInputSchema = z.object({
  _id: z.string().max(64).optional(),
  name: z.string().trim().max(200).optional(),
  sku: z.string().trim().max(100).optional(),
  barcode: z.string().trim().max(80).optional(),
  barcodeFormat: z.enum(BARCODE_FORMATS).nullable().optional(),
  barcodeSource: z.enum(BARCODE_SOURCES).nullable().optional(),
  price: Money,
  comparePrice: ClearableMoney,
  cost: ClearableMoney,
  optionValues: z.array(VariantOptionValue).max(MAX_PRODUCT_OPTIONS).optional(),
  image: z.string().max(2048).optional(),
  mediaId: z.string().max(64).optional(),
  reorderLevel: z.number().finite().min(0).nullable().optional(),
});

const ProductOptionInput = z.object({
  _id: z.string().max(64).optional(),
  name: z.string().trim().min(1).max(100),
  position: z.number().optional(),
  values: z
    .array(
      z.union([
        z.string().max(100),
        z.object({
          _id: z.string().max(64).optional(),
          value: z.string().trim().min(1).max(100),
          colorCode: HexColour.optional(),
          position: z.number().optional(),
        }),
      ]),
    )
    .max(100)
    .default([]),
});

/**
 * A combo's settings and parts (docs/COMBO_PLAN.md §4.2); only a `combo`
 * keeps them. The rules that need the parts (their kinds, units, prices) are
 * the product service's (lib/products/combo-validation.ts).
 */
const ComboInput = z.object({
  priceMode: z.enum(COMBO_PRICE_MODES),
  /** `percent_off` only: more than 0, less than 100. */
  percentOff: z.number().finite().gt(0, "Enter a percent off above 0").lt(100, "Enter a percent off below 100").nullable().optional(),
  items: z
    .array(
      z.object({
        productId: RecordId,
        variantId: RecordId.nullable().optional(),
        qty: z.number().finite().positive("Enter a quantity above 0").max(MAX_COMBO_PART_QTY),
      }),
    )
    .max(MAX_COMBO_ITEMS, `A combo holds at most ${MAX_COMBO_ITEMS} items`),
});

const ProductMediaInput = z.object({
  _id: z.string().max(64).optional(),
  type: z.enum(["image", "video", "external_video"]).optional(),
  url: z.string().trim().min(1).max(2048),
  filename: z.string().max(255).optional(),
  alt: z.string().max(300).optional(),
  position: z.number().optional(),
  mimeType: z.string().max(255).optional(),
  size: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  thumbnailUrl: z.string().max(2048).optional(),
  provider: z.enum(["youtube", "vimeo"]).optional(),
  embedId: z.string().max(64).optional(),
});

export const ProductInputSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(200),
  kind: z.enum(PRODUCT_KINDS).optional(),
  status: z.enum(PRODUCT_STATUSES).optional(),
  description: z.string().max(5000).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  size: z.string().max(PRODUCT_SIZE_MAX).nullable().optional(),
  sku: z.string().trim().max(100).optional(),
  barcode: z.string().trim().max(80).optional(),
  barcodeFormat: z.enum(BARCODE_FORMATS).nullable().optional(),
  barcodeSource: z.enum(BARCODE_SOURCES).nullable().optional(),
  categoryId: OptionalRef,
  brandId: OptionalRef,
  unitId: OptionalRef,
  taxGroupId: OptionalRef,
  defaultSupplierId: OptionalRef,
  chargeTax: z.boolean().optional(),
  /** The share of its price that comes back as loyalty points, in %; null inherits (lib/loyalty/earn-rates.ts). */
  loyaltyEarnPercent: z.number().finite().min(0, "Loyalty points cannot be below 0%").max(100, "Loyalty points cannot be above 100%").nullable().optional(),
  trackStock: z.boolean().optional(),
  /** Keep this product out of the public kiosk catalog. */
  hideOnKiosk: z.boolean().optional(),
  // --- rst-t2 --- never sold on its own (a raw material); the restaurant's menu marks (posmic CG-07, CG3 W4-T7).
  notForSale: z.boolean().optional(),
  allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length).optional(),
  dietary: z.array(z.enum(DIETARY_FLAGS)).max(DIETARY_FLAGS.length).optional(),
  allergenNote: z.string().trim().max(200).nullable().optional(),
  prepInstructions: z.string().trim().max(200).nullable().optional(),
  // --- end rst-t2 ---
  allowNegative: z.boolean().optional(),
  /** G11: keep units by batch with an expiry. */
  trackBatches: z.boolean().optional(),
  /** Days a batch keeps from the day it was made: a made day alone then gives the expiry; null: none. */
  shelfLifeDays: z
    .number()
    .int("Shelf life is a whole number of days")
    .min(1, "Shelf life is at least 1 day")
    .max(MAX_SHELF_LIFE_DAYS, `Shelf life is at most ${MAX_SHELF_LIFE_DAYS} days`)
    .nullable()
    .optional(),
  /** Days before a batch's expiry its alert starts; null: Settings → Notifications' days. */
  expiryAlertDays: z
    .number()
    .int("Alert days are a whole number")
    .min(1, "Alert at least 1 day before")
    .max(MAX_EXPIRY_ALERT_DAYS, `Alert at most ${MAX_EXPIRY_ALERT_DAYS} days before`)
    .nullable()
    .optional(),
  /** CRM 2 P34: keep each unit's serial number (an IMEI); a whole-unit stock item only, never with batches. */
  trackSerials: z.boolean().optional(),
  /** CRM 2 P34: months of warranty from the day a unit is sold; null: none. */
  warrantyMonths: z.number().int("Warranty is a whole number of months").min(1).max(600).nullable().optional(),
  /** BT port wave 4: offered on installments (the till and the application offer only these). */
  installmentEligible: z.boolean().optional(),
  reorderLevel: z.number().finite().min(0).nullable().optional(),
  price: Money,
  comparePrice: ClearableMoney,
  cost: ClearableMoney,
  /** The branches it is sold at; empty = every branch. */
  availableAt: z.array(RecordId).max(500).optional(),
  branchPrices: z.array(BranchPriceInput).max(MAX_BRANCH_PRICES).optional(),
  groupPrices: z.array(GroupPriceInput).max(MAX_GROUP_PRICES).optional(),
  options: z.array(ProductOptionInput).max(MAX_PRODUCT_OPTIONS).optional(),
  variants: z.array(ProductVariantInputSchema).max(MAX_PRODUCT_VARIANTS).optional(),
  media: z.array(ProductMediaInput).max(MAX_PRODUCT_MEDIA).optional(),
  tags: z.array(z.string().max(50)).max(50).optional(),
  externalIds: z.record(z.string().trim().min(1).max(40), z.string().trim().max(200)).optional(),
  /** A combo's price mode and parts; ignored on any other kind. */
  combo: ComboInput.optional(),
  /** CRM 2 P43: the item's number on a scale's label (lib/products/scale-code.ts); null clears it. */
  scaleCode: z.string().trim().regex(/^\d{1,6}$/, "A scale code is 1 to 6 digits").nullable().optional(),
});

export type ProductInput = z.infer<typeof ProductInputSchema>;

export const CreateProductSchema = ProductInputSchema;
export const UpdateProductSchema = ProductInputSchema.partial();
export type ProductUpdateInput = z.infer<typeof UpdateProductSchema>;
