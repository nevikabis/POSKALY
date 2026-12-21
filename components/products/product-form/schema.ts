import * as z from "zod";
import { BARCODE_FORMATS, BARCODE_SOURCES } from "@/lib/barcode/standards";
import { PRODUCT_KINDS, PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { PRODUCT_SIZE_MAX } from "@/lib/pos/product-size";
import { MAX_EXPIRY_ALERT_DAYS, MAX_SHELF_LIFE_DAYS } from "@/lib/inventory/batch-number";
import type { ProductFormCategory } from "@/lib/products/form-options-types";
import type { ComboItemDetail } from "@/lib/products/combo-store";
import type { ProductDetail } from "@/lib/products/product-service";
import type { ProductInput } from "@/lib/products/product-schema";
import { COMBO_PRICE_MODES } from "@/lib/sales/combo-pricing";
import { ALLERGENS, DIETARY_FLAGS } from "@/lib/restaurant/menu-availability";
import type {
  ProductOption,
  ProductVariant,
} from "@/components/products/variants-manager/helpers";

/**
 * The product form's schema, types and the two mappers between the form and
 * the product API: `productToFormValues` (load) and `buildProductPayload`
 * (save). Pure, so the save's shape is unit-tested without a browser. The
 * form component and its section cards all consume this module.
 */

/** "No value" for selects that cannot hold an empty string. */
export const NONE = "none";

export const productFormSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  kind: z.enum(PRODUCT_KINDS),
  status: z.enum(PRODUCT_STATUSES),
  description: z.string().max(5000).optional(),
  notes: z.string().max(2000).optional(),
  /** The pack size the till shows; filled from the name until the user types one. */
  size: z.string().max(PRODUCT_SIZE_MAX).optional(),
  categoryId: z.string(),
  brandId: z.string(),
  unitId: z.string(),
  /** NONE = inherit (category → branch → business default). */
  taxGroupId: z.string(),
  defaultSupplierId: z.string(),
  chargeTax: z.boolean(),
  /** The share of its price that comes back as loyalty points, in %; absent inherits (category → all products). */
  loyaltyEarnPercent: z.number().min(0).max(100).optional(),
  trackStock: z.boolean(),
  /** Hidden only from a public kiosk; it remains available to ordinary POS. */
  hideOnKiosk: z.boolean(),
  // --- rst-t2 --- never sold on its own; the restaurant card's menu marks.
  notForSale: z.boolean(),
  allergens: z.array(z.enum(ALLERGENS)),
  dietary: z.array(z.enum(DIETARY_FLAGS)),
  allergenNote: z.string().max(200),
  prepInstructions: z.string().max(200),
  // --- end rst-t2 ---
  allowNegative: z.boolean(),
  /** G11: keep units by batch with an expiry. */
  trackBatches: z.boolean(),
  /** Days a batch keeps from the day it was made; absent: none. Only with Track batches. */
  shelfLifeDays: z
    .number()
    .int("Shelf life is a whole number of days")
    .min(1, "Shelf life is at least 1 day")
    .max(MAX_SHELF_LIFE_DAYS, `Shelf life is at most ${MAX_SHELF_LIFE_DAYS} days`)
    .optional(),
  /** Days before a batch's expiry its alert starts; absent: Settings → Notifications' days. Only with Track batches. */
  expiryAlertDays: z
    .number()
    .int("Alert days are a whole number")
    .min(1, "Alert at least 1 day before")
    .max(MAX_EXPIRY_ALERT_DAYS, `Alert at most ${MAX_EXPIRY_ALERT_DAYS} days before`)
    .optional(),
  /** CRM 2 P34: each unit keeps its serial number (an IMEI); a whole-unit stock item only, not with batches. */
  trackSerials: z.boolean(),
  /** CRM 2 P34: months of warranty from the sale; absent: none. */
  warrantyMonths: z.number().int("Warranty is a whole number of months").min(1).max(600).optional(),
  /** BT port wave 4: offered on installments. */
  installmentEligible: z.boolean(),
  reorderLevel: z.number().min(0).optional(),
  price: z.number().min(0, "Price cannot be negative"),
  comparePrice: z.number().min(0).optional(),
  /** Absent = unknown, never 0. */
  cost: z.number().min(0).optional(),
  sku: z.string().max(100).optional(),
  barcode: z.string().max(80).optional(),
  barcodeFormat: z.enum(["auto", ...BARCODE_FORMATS]),
  barcodeSource: z.enum(["unspecified", ...BARCODE_SOURCES]),
  /** CRM 2 P43: the item's number on a scale's label; empty: none. */
  scaleCode: z.string().trim().regex(/^\d{0,6}$/, "A scale code is 1 to 6 digits"),
  tags: z.array(z.string()),
  /** The branches it is sold at; empty = every branch (lib/products/branch-catalog.ts). */
  availableAt: z.array(z.string()),
  /** A branch's own price; `variantId` NONE = the product itself and every variant. `key` is the row's client key. */
  branchPrices: z.array(
    z.object({
      key: z.string(),
      locationId: z.string(),
      variantId: z.string(),
      price: z.number().min(0, "Price cannot be negative"),
      comparePrice: z.number().min(0).optional(),
    }),
  ),
  /** A customer group's own price (lib/customers/group-pricing.ts); `variantId` NONE = the product itself and every variant. */
  groupPrices: z.array(
    z.object({
      key: z.string(),
      groupId: z.string(),
      variantId: z.string(),
      price: z.number().min(0, "Price cannot be negative"),
    }),
  ),
  /** A combo's price: a fixed price (`price`), or a percent off its items' total. */
  comboPriceMode: z.enum(COMBO_PRICE_MODES),
  comboPercentOff: z.number().gt(0).lt(100).optional(),
});

export type ProductFormData = z.infer<typeof productFormSchema>;

/**
 * One item of a combo as the editor holds it (lib/products/combo-store.ts
 * `ComboItemDetail`): what it is, its unit and list price, and how much of
 * it one combo holds. `key` is the row's client key.
 */
export type ComboFormItem = ComboItemDetail & { key: string };

export function comboFormItem(item: ComboItemDetail): ComboFormItem {
  return { ...item, key: `${item.productId}:${item.variantId ?? ""}` };
}

export type Category = ProductFormCategory;
export type Brand = { _id: string; name: string };

/** One media entry as the form holds it. */
export type ProductFormMediaItem = {
  _id: string;
  url: string;
  type: "image" | "video" | "external_video";
  mimeType: string;
  filename?: string;
  alt?: string;
  position: number;
  size?: number;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  provider?: "youtube" | "vimeo";
  embedId?: string;
};

export function emptyProductFormValues(defaults: { unitId?: string; trackStock?: boolean; kind?: ProductFormData["kind"] } = {}): ProductFormData {
  return {
    name: "",
    // Clinic port D (posmic CLN-D, D-944): a clinic's new product opens on Service.
    kind: defaults.kind ?? "stock",
    status: "active",
    description: "",
    notes: "",
    size: "",
    categoryId: NONE,
    brandId: NONE,
    unitId: defaults.unitId ?? NONE,
    taxGroupId: NONE,
    defaultSupplierId: NONE,
    chargeTax: true,
    loyaltyEarnPercent: undefined,
    trackStock: defaults.trackStock ?? true,
    hideOnKiosk: false,
    notForSale: false,
    allergens: [],
    dietary: [],
    allergenNote: "",
    prepInstructions: "",
    allowNegative: false,
    trackBatches: false,
    shelfLifeDays: undefined,
    expiryAlertDays: undefined,
    trackSerials: false,
    warrantyMonths: undefined,
    installmentEligible: false,
    reorderLevel: undefined,
    price: 0,
    comparePrice: undefined,
    cost: undefined,
    sku: "",
    barcode: "",
    barcodeFormat: "auto",
    barcodeSource: "unspecified",
    scaleCode: "",
    tags: [],
    availableAt: [],
    branchPrices: [],
    groupPrices: [],
    comboPriceMode: "fixed",
    comboPercentOff: undefined,
  };
}

const refOrNone = (value: string | null | undefined) => value || NONE;

/** A stored product → the form's values, options, variants, media and combo items. */
export function productToFormValues(product: ProductDetail): {
  values: ProductFormData;
  options: ProductOption[];
  variants: ProductVariant[];
  media: ProductFormMediaItem[];
  comboItems: ComboFormItem[];
} {
  return {
    comboItems: (product.combo?.items ?? []).map(comboFormItem),
    values: {
      name: product.name,
      kind: product.kind ?? "stock",
      status: product.status,
      description: product.description ?? "",
      notes: product.notes ?? "",
      size: product.size ?? "",
      categoryId: refOrNone(product.categoryId),
      brandId: refOrNone(product.brandId),
      unitId: refOrNone(product.unitId),
      taxGroupId: refOrNone(product.taxGroupId),
      defaultSupplierId: refOrNone(product.defaultSupplierId),
      chargeTax: product.chargeTax !== false,
      loyaltyEarnPercent: product.loyaltyEarnPercent ?? undefined,
      trackStock: product.trackStock !== false,
      hideOnKiosk: product.hideOnKiosk === true,
      notForSale: product.notForSale === true,
      allergens: (product.allergens ?? []).filter((key): key is (typeof ALLERGENS)[number] => (ALLERGENS as readonly string[]).includes(key)),
      dietary: (product.dietary ?? []).filter((key): key is (typeof DIETARY_FLAGS)[number] => (DIETARY_FLAGS as readonly string[]).includes(key)),
      allergenNote: product.allergenNote ?? "",
      prepInstructions: product.prepInstructions ?? "",
      allowNegative: product.allowNegative === true,
      trackBatches: product.trackBatches === true,
      shelfLifeDays: product.shelfLifeDays ?? undefined,
      expiryAlertDays: product.expiryAlertDays ?? undefined,
      trackSerials: product.trackSerials === true,
      warrantyMonths: product.warrantyMonths ?? undefined,
      installmentEligible: product.installmentEligible === true,
      reorderLevel: product.reorderLevel ?? undefined,
      price: product.price ?? 0,
      comparePrice: product.comparePrice ?? undefined,
      cost: product.cost ?? undefined,
      sku: product.sku ?? "",
      barcode: product.barcode ?? "",
      barcodeFormat: product.barcodeFormat ?? "auto",
      barcodeSource: product.barcodeSource ?? "unspecified",
      scaleCode: product.scaleCode ?? "",
      tags: product.tags ?? [],
      availableAt: product.availableAt ?? [],
      branchPrices: (product.branchPrices ?? []).map((entry, index) => ({
        key: `bp-${index}-${entry.locationId}`,
        locationId: entry.locationId,
        variantId: entry.variantId ?? NONE,
        price: entry.price,
        comparePrice: entry.comparePrice ?? undefined,
      })),
      groupPrices: (product.groupPrices ?? []).map((entry, index) => ({
        key: `gp-${index}-${entry.groupId}`,
        groupId: entry.groupId,
        variantId: entry.variantId ?? NONE,
        price: entry.price,
      })),
      comboPriceMode: product.combo?.priceMode ?? "fixed",
      comboPercentOff: product.combo?.percentOff ?? undefined,
    },
    options: (product.options ?? []).map((option, index) => ({
      id: option._id,
      name: option.name,
      position: option.position ?? index,
      values: (option.values ?? []).map((value, valueIndex) => ({
        id: value._id,
        value: value.value,
        ...(value.colorCode ? { colorCode: value.colorCode } : {}),
        position: value.position ?? valueIndex,
      })),
    })),
    variants: (product.variants ?? []).map((variant) => ({
      id: variant._id,
      storedId: variant._id,
      name: variant.name,
      sku: variant.sku ?? "",
      barcode: variant.barcode ?? "",
      barcodeFormat: variant.barcodeFormat,
      barcodeSource: variant.barcodeSource,
      price: variant.price,
      comparePrice: variant.comparePrice ?? undefined,
      cost: variant.cost ?? undefined,
      reorderLevel: variant.reorderLevel ?? undefined,
      mediaId: variant.mediaId,
      stock: variant.stock,
      optionValues: (variant.optionValues ?? []).map((value) => ({
        optionId: value.optionId,
        optionName: value.optionName ?? "",
        valueId: value.valueId,
        value: value.value,
        ...(value.colorCode ? { colorCode: value.colorCode } : {}),
      })),
    })),
    media: [...(product.media ?? [])]
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((item, index) => ({
        _id: item._id,
        url: item.url,
        type: item.type ?? "image",
        mimeType: item.mimeType ?? "image/jpeg",
        filename: item.filename,
        alt: item.alt,
        position: item.position ?? index,
        size: item.size,
        width: item.width,
        height: item.height,
        thumbnailUrl: item.thumbnailUrl,
        provider: item.provider,
        embedId: item.embedId,
      })),
  };
}

const refOrNull = (value: string) => (value && value !== NONE ? value : null);

/**
 * The form → the product API's body. On an edit, an emptied optional field is
 * sent as `null` so the server clears it (an absent key keeps the stored
 * value); cost is left out entirely for a seat that may not see it, and the
 * loyalty % for one that may not set the rates (`settings.loyalty`).
 *
 * A combo (docs/COMBO_PLAN.md §4.7) sends its price mode and items and none
 * of what it does not keep: no variants, stock policy, tax class, loyalty %,
 * cost, compare-at, unit, or branch and group prices. A percent-off combo's
 * price is the server's to work out; `comboPrice` is the editor's figure.
 */
export function buildProductPayload(input: {
  values: ProductFormData;
  options: ProductOption[];
  variants: ProductVariant[];
  media: ProductFormMediaItem[];
  isEdit: boolean;
  canViewCost: boolean;
  canSetLoyalty?: boolean;
  comboItems?: ComboFormItem[];
  /** A percent-off combo's price as the editor works it out. */
  comboPrice?: number;
}): ProductInput {
  if (input.values.kind === "combo") return buildComboPayload(input);
  const { values, isEdit, canViewCost } = input;
  const clearable = <T,>(value: T | undefined | null): T | null | undefined =>
    value === undefined || value === null ? (isEdit ? null : undefined) : value;
  const text = (value: string | undefined) => {
    const trimmed = (value ?? "").trim();
    return trimmed ? trimmed : isEdit ? null : undefined;
  };
  const hasVariants = input.variants.length > 0;

  const payload: ProductInput = {
    name: values.name.trim(),
    kind: values.kind,
    status: values.status,
    description: text(values.description),
    notes: text(values.notes),
    size: text(values.size),
    categoryId: refOrNull(values.categoryId),
    brandId: refOrNull(values.brandId),
    unitId: refOrNull(values.unitId),
    taxGroupId: refOrNull(values.taxGroupId),
    defaultSupplierId: refOrNull(values.defaultSupplierId),
    chargeTax: values.kind === "gift_card" ? false : values.chargeTax,
    trackStock: values.kind === "stock" ? values.trackStock : false,
    hideOnKiosk: values.hideOnKiosk,
    notForSale: values.notForSale,
    allergens: values.allergens,
    dietary: values.dietary,
    allergenNote: text(values.allergenNote) ?? null,
    prepInstructions: text(values.prepInstructions) ?? null,
    allowNegative: values.allowNegative,
    trackBatches: values.kind === "stock" && values.trackStock ? values.trackBatches : false,
    // A shelf life only for an item kept by batch: turning batches off clears it.
    shelfLifeDays: clearable(values.kind === "stock" && values.trackStock && values.trackBatches ? values.shelfLifeDays : undefined),
    expiryAlertDays: clearable(values.kind === "stock" && values.trackStock && values.trackBatches ? values.expiryAlertDays : undefined),
    // CRM 2 P34: only a stock item kept by unit, never by batch, keeps serial numbers (the server says why not).
    trackSerials: values.kind === "stock" && values.trackStock && !values.trackBatches ? values.trackSerials : false,
    warrantyMonths: clearable(values.warrantyMonths),
    installmentEligible: values.kind === "stock" || values.kind === "service" ? values.installmentEligible : false,
    reorderLevel: clearable(values.reorderLevel),
    price: hasVariants ? Math.min(...input.variants.map((variant) => variant.price)) : values.price,
    comparePrice: hasVariants ? undefined : clearable(values.comparePrice),
    ...(canViewCost ? { cost: hasVariants ? undefined : clearable(values.cost) } : {}),
    ...(input.canSetLoyalty ? { loyaltyEarnPercent: values.kind === "gift_card" ? clearable(undefined) : clearable(values.loyaltyEarnPercent) } : {}),
    sku: (values.sku ?? "").trim() || undefined,
    barcode: (values.barcode ?? "").trim() || undefined,
    barcodeFormat: values.barcodeFormat === "auto" ? (isEdit ? null : undefined) : values.barcodeFormat,
    barcodeSource: values.barcodeSource === "unspecified" ? (isEdit ? null : undefined) : values.barcodeSource,
    // CRM 2 P43: a label names one item, so a product with variants or a gift card keeps none.
    scaleCode: hasVariants || values.kind === "gift_card" ? clearable(undefined) : text(values.scaleCode),
    tags: values.tags,
    availableAt: values.availableAt,
    branchPrices: values.branchPrices.map((entry) => ({
      locationId: entry.locationId,
      variantId: entry.variantId && entry.variantId !== NONE ? entry.variantId : null,
      price: entry.price,
      ...(entry.comparePrice !== undefined ? { comparePrice: entry.comparePrice } : {}),
    })),
    // A gift card is sold at its value: no group prices.
    groupPrices:
      values.kind === "gift_card"
        ? []
        : values.groupPrices.map((entry) => ({
            groupId: entry.groupId,
            variantId: entry.variantId && entry.variantId !== NONE ? entry.variantId : null,
            price: entry.price,
          })),
    options: input.options.map((option, index) => ({
      _id: option.id,
      name: option.name.trim(),
      position: option.position ?? index,
      values: option.values.map((value, valueIndex) => ({
        _id: value.id,
        value: value.value.trim(),
        ...(value.colorCode ? { colorCode: value.colorCode } : {}),
        position: value.position ?? valueIndex,
      })),
    })),
    variants: input.variants.map((variant) => ({
      ...(variant.storedId ? { _id: variant.storedId } : {}),
      name: variant.name,
      sku: variant.sku?.trim() || undefined,
      barcode: variant.barcode?.trim() || undefined,
      barcodeFormat: variant.barcodeFormat ?? (isEdit ? null : undefined),
      barcodeSource: variant.barcodeSource ?? (isEdit ? null : undefined),
      price: variant.price,
      comparePrice: clearable(variant.comparePrice),
      ...(canViewCost ? { cost: clearable(variant.cost) } : {}),
      reorderLevel: clearable(variant.reorderLevel),
      ...(variant.mediaId ? { mediaId: variant.mediaId } : {}),
      optionValues: variant.optionValues.map((value) => ({
        optionId: value.optionId,
        optionName: value.optionName,
        valueId: value.valueId,
        value: value.value,
        ...(value.colorCode ? { colorCode: value.colorCode } : {}),
      })),
    })),
    media: mediaPayload(input.media),
  };
  // Leave undefined keys out: JSON drops them, but the payload is also typed and tested.
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)) as ProductInput;
}

function buildComboPayload(input: Parameters<typeof buildProductPayload>[0]): ProductInput {
  const { values, isEdit } = input;
  const text = (value: string | undefined) => {
    const trimmed = (value ?? "").trim();
    return trimmed ? trimmed : isEdit ? null : undefined;
  };
  const percentMode = values.comboPriceMode === "percent_off";
  const payload: ProductInput = {
    name: values.name.trim(),
    kind: "combo",
    status: values.status,
    description: text(values.description),
    notes: text(values.notes),
    categoryId: refOrNull(values.categoryId),
    brandId: refOrNull(values.brandId),
    price: percentMode ? Math.max(0, input.comboPrice ?? 0) : values.price,
    sku: (values.sku ?? "").trim() || undefined,
    barcode: (values.barcode ?? "").trim() || undefined,
    barcodeFormat: values.barcodeFormat === "auto" ? (isEdit ? null : undefined) : values.barcodeFormat,
    barcodeSource: values.barcodeSource === "unspecified" ? (isEdit ? null : undefined) : values.barcodeSource,
    tags: values.tags,
    availableAt: values.availableAt,
    branchPrices: [],
    groupPrices: [],
    options: [],
    variants: [],
    combo: {
      priceMode: values.comboPriceMode,
      percentOff: percentMode ? (values.comboPercentOff ?? null) : null,
      items: (input.comboItems ?? []).map((item) => ({ productId: item.productId, variantId: item.variantId, qty: item.qty })),
    },
    media: mediaPayload(input.media),
  };
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)) as ProductInput;
}

function mediaPayload(media: ProductFormMediaItem[]): ProductInput["media"] {
  return media.map((item, index) => ({
    _id: item._id,
    type: item.type,
    url: item.url,
    ...(item.filename ? { filename: item.filename } : {}),
    ...(item.alt ? { alt: item.alt } : {}),
    position: index,
    ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    ...(typeof item.size === "number" ? { size: item.size } : {}),
    ...(typeof item.width === "number" ? { width: item.width } : {}),
    ...(typeof item.height === "number" ? { height: item.height } : {}),
    ...(item.thumbnailUrl ? { thumbnailUrl: item.thumbnailUrl } : {}),
    ...(item.provider ? { provider: item.provider } : {}),
    ...(item.embedId ? { embedId: item.embedId } : {}),
  }));
}
