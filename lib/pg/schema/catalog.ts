import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import type { GlobalVariantType } from "../../catalog/global-variants";
import type { BarcodeFormat, BarcodeSource } from "../../barcode/standards";
import type { TemplateCategory, TemplateLocale } from "../../invoice-templates/types";
import type { ProductKind, ProductStatus } from "../../products/product-kinds";
import type { ComboPriceMode } from "../../sales/combo-pricing";
import type { TaxRateKind, TaxTreatment } from "../../tax/tax-constants";
import { at, idPk, idRef, money, qty, rate, table, timestamps } from "../columns";
import { customerGroups, suppliers } from "./parties";

/**
 * The catalog domain: what is sold, how it is taxed, and where it is sold.
 *
 * Mongo model → table:
 * - Unit (models/unit.model.ts) → `units`
 * - Brand (models/brand.model.ts) → `brands`
 * - TaxRate (models/tax-rate.model.ts) → `tax_rates`
 * - TaxGroup (models/tax-group.model.ts) → `tax_groups`; its `components`
 *   array → child table `tax_group_components` ("which groups charge this
 *   rate" is a query, and the rate is a foreign key)
 * - Category (models/category.model.ts) → `categories`; its `options`
 *   (option templates with their values) → JSONB
 * - GlobalVariant (models/global-variant.model.ts) → `global_variants`; its
 *   `values` → JSONB
 * - Location (models/location.model.ts) → `locations`
 * - Register (models/register.model.ts) → `registers`
 * - Product (models/product.model.ts) → `products`, and:
 *   - a combo's settings and parts (posify's own, docs/COMBO_PLAN.md) →
 *     `product_combos` and `product_combo_items`
 *   - `variants` → child table `product_variants`, keeping each variant's id
 *     (sales, stock levels and the barcode registry name it); a variant's
 *     `optionValues` → JSONB on its row
 *   - `availableAt` → child table `product_available_at` (one row per branch;
 *     the till filters on it, and a branch it names cannot be deleted)
 *   - `branchPrices` → child table `product_branch_prices`
 *   - `groupPrices` → child table `product_group_prices`
 *   - `options` and `media` → JSONB (shown and saved with the product, never
 *     filtered on)
 *   - `priceRange` → two money columns, `price_range_min` and
 *     `price_range_max`, both set or both null
 *   - `images` and `tags` → `text[]`; `externalIds` (a Map) → JSONB
 * - BarcodeRegistry (models/barcode-registry.model.ts) → `barcode_registry`
 * - InvoiceTemplate (models/invoice-template.model.ts) → `invoice_templates`;
 *   its Mixed `canvas`, `format` and `elements` → JSONB
 *
 * Child tables keep the array's order in `position` (0, 1, 2 …), so a product
 * reads back exactly as it was saved. Read them ordered by it.
 *
 * Indexes: every Mongo index is here, unique, partial and sparse ones with
 * the same rule, except one that only repeats the leading columns of another
 * index on the same table (registers' `locationId`). Unique indexes carry
 * explicit names: the services tell which rule a duplicate broke by the
 * error's `constraint` (Mongo's `keyPattern`), e.g. `units_symbol_key`
 * against `units_name_key`.
 *
 * Mongo's enums are `CHECK` constraints ({@link oneOf}). Each list is
 * checked against the code's own type ({@link allOf}), so a value added in
 * code fails typecheck here until it is listed, and the listing then needs a
 * migration (a new language for invoice templates is one). The other value
 * rules stay in the services, as the Mongoose validators kept them, each
 * with its own message: lengths, ranges, decimal places. A numeric column
 * rounds a value with more decimals than it holds instead of refusing it, so
 * the service checks the places first (tax rates: 4).
 *
 * Foreign keys are declared here, the two to another domain's tables too
 * (wired by T3.7): a product's default supplier (NO ACTION: deleteSupplier
 * counts every `ref: "Supplier"`, lib/locations/references.ts) and a group
 * price's customer group (CASCADE, see the column). The delete rules follow
 * the Mongo services:
 * - NO ACTION (refuse) where the service refuses to delete a record still in
 *   use: a category, brand, unit or tax group with products, a tax rate in a
 *   group, a branch with registers, products or kiosks selling from it.
 * - CASCADE where the rows belong to their parent: a product's variants,
 *   branches, prices and registry barcodes; a group's components; a removed
 *   variant's branch prices, group prices and registry barcodes ("a removed
 *   variant takes its branch prices with it", lib/products/product-service.ts).
 *
 * Two write orders the Wave 4 services keep, since PostgreSQL checks a
 * foreign key and a unique index statement by statement:
 * - A product and its variants are written before their `barcode_registry`
 *   rows (the Mongo code reserves the barcodes first), in one transaction.
 *   A variant is updated in place, never deleted and inserted again: other
 *   domains point at its id.
 * - A new default branch or invoice template is set after the old one is
 *   cleared, as `moveDefaultTo` (lib/locations/locations.ts) already does.
 */

// ── Enums ────────────────────────────────────────────────────────────────────

/**
 * A literal list that must name every value of `T`, or it does not compile.
 * The lists are written out here rather than imported: the modules that hold
 * them at runtime import through `@/` paths, which drizzle-kit cannot load,
 * so only their types are imported, and types are erased.
 */
function allOf<T extends string>() {
  return <const V extends readonly T[]>(
    values: V & (Exclude<T, V[number]> extends never ? unknown : { missing: Exclude<T, V[number]> }),
  ): V => values;
}

/** `CHECK (<column> in (…))`, the database's copy of a mongoose `enum`. A null passes, as an absent field did. */
function oneOf(name: string, column: AnyPgColumn, values: readonly string[]) {
  if (!values.every((value) => /^[a-z0-9_]+$/.test(value))) throw new Error(`${name}: not a plain value list`);
  return check(name, sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`);
}

/** lib/products/product-kinds.ts */
const PRODUCT_KINDS = allOf<ProductKind>()(["stock", "service", "gift_card", "combo", "digital"]);
const PRODUCT_STATUSES = allOf<ProductStatus>()(["active", "draft", "archived"]);
/** lib/sales/combo-pricing.ts */
const COMBO_PRICE_MODES = allOf<ComboPriceMode>()(["fixed", "percent_off"]);
/** lib/tax/tax-constants.ts */
const TAX_RATE_KINDS = allOf<TaxRateKind>()(["percent", "fixed", "withholding"]);
const TAX_TREATMENTS = allOf<TaxTreatment>()(["standard", "zero_rated", "exempt", "out_of_scope"]);
/** lib/barcode/standards.ts */
const BARCODE_FORMATS = allOf<BarcodeFormat>()(["ean13", "upca", "gtin14", "code128"]);
const BARCODE_SOURCES = allOf<BarcodeSource>()(["manufacturer", "gs1", "internal"]);
/** models/global-variant.model.ts */
const GLOBAL_VARIANT_TYPES = allOf<GlobalVariantType>()(["text", "color"]);
/** lib/invoice-templates/types.ts; the locales are config/i18n.config.ts's. */
const TEMPLATE_CATEGORIES = allOf<TemplateCategory>()(["receipt", "invoice", "quotation"]);
const TEMPLATE_LOCALES = allOf<TemplateLocale>()([
  "en", "bn", "ar", "es", "fr", "de", "tr", "hi", "nl", "zh", "ja", "zu", "xh", "af", "sw", "ha", "yo", "ig",
]);

// ── JSONB shapes ─────────────────────────────────────────────────────────────

/** One value of a variant option ("Small", "Red"); option templates use it too. */
export type OptionValueJson = {
  _id: string;
  value: string;
  colorCode?: string;
  position: number;
};

/** A variant option with its values ("Size": S, M, L): `products.options`, `categories.options`. */
export type OptionJson = {
  _id: string;
  name: string;
  values: OptionValueJson[];
  position: number;
};

/** Which option value a variant stands for: `product_variants.option_values`. */
export type VariantOptionValueJson = {
  optionId: string;
  optionName?: string;
  valueId: string;
  value: string;
  colorCode?: string;
};

/** One image or video of a product: `products.media`. */
export type ProductMediaJson = {
  _id: string;
  type: "image" | "video" | "external_video";
  url: string;
  filename?: string;
  alt?: string;
  position: number;
  mimeType?: string;
  size?: number;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  /** external_video only. */
  provider?: "youtube" | "vimeo";
  embedId?: string;
};

// ── Units, brands, tax ───────────────────────────────────────────────────────

/** A unit of measure; `decimals` (0–6) is how many places a quantity in it may carry. */
export const units = table(
  "units",
  {
    _id: idPk(),
    name: text().notNull(),
    symbol: text().notNull(),
    decimals: smallint().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("units_name_key").on(t.name), uniqueIndex("units_symbol_key").on(t.symbol)],
);

/** A manufacturer or label products are grouped by. */
export const brands = table(
  "brands",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Lower case: the import's matching key. */
    slug: text().notNull(),
    description: text(),
    logo: text(),
    website: text(),
    order: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    /** Products of this brand, any status but archived. Kept by lib/catalog. */
    productCount: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("brands_slug_key").on(t.slug),
    index("brands_is_active_order_name_idx").on(t.isActive, t.order, t.name),
  ],
);

/**
 * One tax at one percentage ("VAT 15%"), or a fixed amount per unit ("Bag
 * levy 0.10", G4), charged only through a tax group; or a withholding rate
 * ("TDS 10%", G16), held back from a supplier's payment and never in a group.
 */
export const taxRates = table(
  "tax_rates",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Upper case; unique when set and not blank. */
    code: text(),
    kind: text().$type<TaxRateKind>().notNull().default("percent"),
    /** Percent, 0–1000 (G3), at most 4 places; 0 for a fixed rate. */
    rate: rate().notNull(),
    /** A fixed rate's amount per unit (G4); null for the others. */
    amount: money(),
    /** A change set ahead (G5): `scheduledFrom` with the new percent (or a fixed rate's new amount). */
    scheduledRate: rate(),
    scheduledAmount: money(),
    scheduledFrom: at(),
    /** When the change ends and the rate's own is back (G20); null: it stays. */
    scheduledUntil: at(),
    description: text(),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("tax_rates_name_key").on(t.name),
    // Mongo: unique where `code` is a non-empty string.
    uniqueIndex("tax_rates_code_key").on(t.code).where(sql`${t.code} <> ''`),
    // Mongo: sparse. "Which scheduled changes have started".
    index("tax_rates_scheduled_from_idx").on(t.scheduledFrom).where(sql`${t.scheduledFrom} is not null`),
    oneOf("tax_rates_kind_check", t.kind, TAX_RATE_KINDS),
  ],
);

/** A product's or category's tax class: the rates it charges, in `tax_group_components`. */
export const taxGroups = table(
  "tax_groups",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Upper case; unique when set and not blank. */
    code: text(),
    description: text(),
    /** How its sales are reported (G8); a label only. */
    treatment: text().$type<TaxTreatment>().notNull().default("standard"),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("tax_groups_name_key").on(t.name),
    uniqueIndex("tax_groups_code_key").on(t.code).where(sql`${t.code} <> ''`),
    oneOf("tax_groups_treatment_check", t.treatment, TAX_TREATMENTS),
  ],
);

/**
 * TaxGroup.components: one rate a group charges, at most 5 per group. A
 * compound rate is charged on the price plus the rates before it, so the
 * order (`position`) matters.
 */
export const taxGroupComponents = table(
  "tax_group_components",
  {
    _id: idPk(),
    taxGroupId: idRef()
      .notNull()
      .references(() => taxGroups._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    rateId: idRef()
      .notNull()
      .references(() => taxRates._id),
    compound: boolean().notNull().default(false),
  },
  (t) => [
    // A rate appears in a group once (the Mongo validator).
    uniqueIndex("tax_group_components_group_rate_key").on(t.taxGroupId, t.rateId),
    // "Which groups charge this rate": the rate's delete guard.
    index("tax_group_components_rate_id_idx").on(t.rateId),
  ],
);

// ── Categories and option templates ──────────────────────────────────────────

/** The category tree, at most 3 deep (lib/catalog/categories.ts). */
export const categories = table(
  "categories",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Lower case: the import's matching key. */
    slug: text().notNull(),
    description: text(),
    image: text(),
    /** One of the built-in icons (lib/catalog/category-icons.ts), worn instead of an image. */
    icon: text(),
    parentId: idRef().references((): AnyPgColumn => categories._id),
    /** Null: the parent's, then the branch's, then the business's. */
    taxGroupId: idRef().references(() => taxGroups._id),
    /** Percent; null: the parent's, then Settings → Loyalty. */
    loyaltyEarnPercent: rate(),
    order: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    /** Products filed directly here, any status but archived. Kept by lib/catalog. */
    productCount: integer().notNull().default(0),
    /** The variant options a product filed here starts with. */
    options: jsonb().$type<OptionJson[]>().notNull().default([]),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("categories_slug_key").on(t.slug),
    index("categories_parent_id_order_idx").on(t.parentId, t.order),
    index("categories_is_active_order_idx").on(t.isActive, t.order),
    index("categories_tax_group_id_idx").on(t.taxGroupId),
  ],
);

/** An option template ("Size": S, M, L), attached to any product from the product form. */
export const globalVariants = table(
  "global_variants",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Words, or colours (a swatch per value). */
    type: text().$type<GlobalVariantType>().notNull().default("text"),
    values: jsonb().$type<OptionValueJson[]>().notNull().default([]),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    oneOf("global_variants_type_check", t.type, GLOBAL_VARIANT_TYPES),
    index("global_variants_position_created_at_idx").on(t.position, t.createdAt),
    index("global_variants_is_active_position_idx").on(t.isActive, t.position),
  ],
);

// ── Branches and registers ───────────────────────────────────────────────────

/** A branch: where stock sits and registers stand. */
export const locations = table(
  "locations",
  {
    _id: idPk(),
    name: text().notNull(),
    /** Upper case; unique when set (an empty string counts, as in Mongo). */
    code: text(),
    address: text(),
    phone: text(),
    /** Lower case. */
    email: text(),
    receiptHeader: text(),
    receiptFooter: text(),
    isDefault: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    sellsAtCounter: boolean().notNull().default(true),
    stocksInventory: boolean().notNull().default(true),
    /** A kiosk's stock branch; the reference keeps that branch from being deleted under it. */
    stockFromLocationId: idRef().references((): AnyPgColumn => locations._id),
    acceptsReturns: boolean().notNull().default(true),
    defaultTaxGroupId: idRef().references(() => taxGroups._id),
    /** The branch's own tax registration (G1: a GSTIN per state); null prints the business's. */
    taxRegistrationNumber: text(),
    /** IANA zone for staff sign-in hours; null: the business's. */
    timezone: text(),
    notes: text(),
    ...timestamps(),
  },
  (t) => [
    index("locations_is_active_name_idx").on(t.isActive, t.name),
    // One default branch. Mongo kept this index plain and cleared the old
    // default in a hook; here the database holds the rule (§4.3).
    uniqueIndex("locations_one_default_key").on(t.isDefault).where(sql`${t.isDefault}`),
    // Mongo: unique where `code` is a string.
    uniqueIndex("locations_code_key").on(t.code).where(sql`${t.code} is not null`),
  ],
);

/**
 * A branch's tax override (G14): wherever a product lands on `fromGroupId`,
 * this branch charges `toGroupId` instead, or nothing (null) — a state that
 * does not tax food, a free zone. One per group per branch.
 */
export const taxGroupBranchOverrides = table(
  "tax_group_branch_overrides",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { onDelete: "cascade" }),
    fromGroupId: idRef()
      .notNull()
      .references(() => taxGroups._id, { onDelete: "cascade" }),
    /** Null: tax-free at this branch. */
    toGroupId: idRef().references(() => taxGroups._id),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("tax_group_branch_overrides_location_from_key").on(t.locationId, t.fromGroupId),
    index("tax_group_branch_overrides_to_group_id_idx").on(t.toGroupId),
  ],
);

/** A till at a branch. */
export const registers = table(
  "registers",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references(() => locations._id),
    name: text().notNull(),
    /** Upper case; unique within its branch. */
    code: text().notNull(),
    receiptPrefix: text(),
    /** A QZ Tray printer name; null prints through the browser. */
    printerProfile: text(),
    drawerKick: boolean().notNull().default(true),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("registers_location_id_code_key").on(t.locationId, t.code),
    index("registers_location_id_is_active_name_idx").on(t.locationId, t.isActive, t.name),
  ],
);

// ── Products ─────────────────────────────────────────────────────────────────

/**
 * A product as the business sells and stocks it. `stock` (here and on each
 * variant) is a cache of on-hand across branches that only the stock ledger
 * writes; a null `cost` means unknown, never 0.
 */
export const products = table(
  "products",
  {
    _id: idPk(),
    name: text().notNull(),
    kind: text().$type<ProductKind>().notNull().default("stock"),
    status: text().$type<ProductStatus>().notNull().default("active"),
    description: text(),
    /** Internal; never printed. */
    notes: text(),
    /** The pack size as the till shows it ("12 fl oz", "5 lb"); null reads it off the name (lib/pos/product-size.ts). */
    size: text(),
    /** BT port wave 1 (grocery weights): the product's fixed tare (its container), in its own unit; null: none. */
    tareQty: qty(),
    sku: text(),
    skuNormalized: text(),
    barcode: text(),
    barcodeNormalized: text(),
    barcodeFormat: text().$type<BarcodeFormat>(),
    barcodeSource: text().$type<BarcodeSource>(),
    categoryId: idRef().references(() => categories._id),
    brandId: idRef().references(() => brands._id),
    /** Null: whole pieces. */
    unitId: idRef().references(() => units._id),
    /** Null: the category chain's, then the branch's, then the business's. */
    taxGroupId: idRef().references(() => taxGroups._id),
    /** Percent; null: the category chain's, then Settings → Loyalty. */
    loyaltyEarnPercent: rate(),
    chargeTax: boolean().notNull().default(true),
    trackStock: boolean().notNull().default(true),
    /** Do not expose this product on a public kiosk catalog. */
    hideOnKiosk: boolean().notNull().default(false),
    /**
     * Posmic D-817 (R1): never sold on its own: left off the till, the counter, a table's menu and the kiosk
     * (lib/pos/list-products.ts `sellableAtConditions`). A catering package's bill item and the catering event charge: the
     * final bill sells them through their module and the quotation is not a sale.
     */
    notForSale: boolean().notNull().default(false),
    allowNegative: boolean().notNull().default(false),
    trackBatches: boolean().notNull().default(false),
    /** Days a batch keeps from the day it was made: a made day alone then gives the expiry. Null: none. */
    shelfLifeDays: integer(),
    /** Days before a batch's expiry its alert starts; null: Settings → Notifications' days. */
    expiryAlertDays: integer(),
    reorderLevel: qty(),
    defaultSupplierId: idRef().references((): AnyPgColumn => suppliers._id, { name: "products_default_supplier_id_fkey" }),
    price: money().notNull(),
    comparePrice: money(),
    cost: money(),
    /** Derived from the variants' (or the product's) price. */
    priceRangeMin: money(),
    priceRangeMax: money(),
    options: jsonb().$type<OptionJson[]>().notNull().default([]),
    media: jsonb().$type<ProductMediaJson[]>().notNull().default([]),
    /** Derived from `media`: the image URLs, in order. */
    images: text().array().notNull().default([]),
    tags: text().array().notNull().default([]),
    /** Ids in other systems, by system name. */
    externalIds: jsonb().$type<Record<string, string>>(),
    /** Cache: on hand across branches and variants. The stock ledger writes it. */
    stock: qty().notNull().default(0),
    /**
     * CRM 2 P34: each unit has its own serial number (an IMEI), kept in
     * `stock_serials`. Only a stock item counted in whole units, never with
     * Track batches.
     */
    trackSerials: boolean().notNull().default(false),
    /** CRM 2 P34: months of warranty from the day a unit is sold; null: none. */
    warrantyMonths: integer(),
    /** BT port wave 4 (posmic CG3 W2-T1): may be sold on instalments. */
    installmentEligible: boolean().notNull().default(false),
    /** CRM 2 P43: the item's code inside a scale's label barcode (its PLU), digits; unique when set. */
    scaleCode: text(),
    // --- rst-t2 --- (posmic CG-07, CG3 W4-T7): the menu marks the restaurant's product card writes and a kitchen ticket copies.
    /** The EU's fourteen allergens it contains (lib/restaurant/menu-availability.ts `ALLERGENS`). */
    allergens: text().array().notNull().default([]),
    /** How the kitchen should make it, copied onto each ticket item it is sent as. */
    prepInstructions: varchar({ length: 200 }),
    /** A short free-text note beside the allergens ("May contain traces of nuts"). */
    allergenNote: varchar({ length: 200 }),
    /** Dietary flags (menu-availability.ts `DIETARY_FLAGS`). */
    dietary: text().array().notNull().default([]),
    // --- end rst-t2 ---
    ...timestamps(),
  },
  (t) => [
    oneOf("products_kind_check", t.kind, PRODUCT_KINDS),
    // --- rst-t2 ---
    check(
      "products_allergens_check",
      sql`${t.allergens} <@ array['gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soybeans', 'milk', 'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs']::text[]`,
    ),
    check("products_dietary_check", sql`${t.dietary} <@ array['vegetarian', 'vegan', 'halal', 'gluten_free', 'spicy']::text[]`),
    // --- end rst-t2 ---
    // CRM 2 P34: a serial is one unit of a tracked stock item, never a batch's.
    check("products_track_serials_check", sql`not ${t.trackSerials} or (${t.kind} = 'stock' and ${t.trackStock} and not ${t.trackBatches})`),
    check("products_warranty_months_check", sql`${t.warrantyMonths} is null or ${t.warrantyMonths} between 1 and 600`),
    check("products_shelf_life_days_check", sql`${t.shelfLifeDays} is null or ${t.shelfLifeDays} between 1 and 10950`),
    check("products_expiry_alert_days_check", sql`${t.expiryAlertDays} is null or ${t.expiryAlertDays} between 1 and 3650`),
    check("products_scale_code_check", sql`${t.scaleCode} ~ '^[0-9]{1,6}$'`),
    // The scale label's lookup (P44).
    uniqueIndex("products_scale_code_key").on(t.scaleCode).where(sql`${t.scaleCode} is not null`),
    oneOf("products_status_check", t.status, PRODUCT_STATUSES),
    oneOf("products_barcode_format_check", t.barcodeFormat, BARCODE_FORMATS),
    oneOf("products_barcode_source_check", t.barcodeSource, BARCODE_SOURCES),
    // The product list: newest first, by status, within a category or a brand.
    // NULLS FIRST is how `ORDER BY created_at DESC` sorts; Drizzle's bare
    // `.desc()` writes NULLS LAST, an index that order cannot use.
    index("products_created_at_idx").on(t.createdAt.desc().nullsFirst()),
    index("products_status_created_at_idx").on(t.status, t.createdAt.desc().nullsFirst()),
    index("products_category_id_status_created_at_idx").on(t.categoryId, t.status, t.createdAt.desc().nullsFirst()),
    index("products_brand_id_status_created_at_idx").on(t.brandId, t.status, t.createdAt.desc().nullsFirst()),
    // Delete guards and "which products use this".
    index("products_unit_id_idx").on(t.unitId),
    index("products_tax_group_id_idx").on(t.taxGroupId),
    index("products_default_supplier_id_idx").on(t.defaultSupplierId),
    index("products_name_idx").on(t.name),
    // The scanner and the search. SKUs are also matched by prefix, which a
    // plain index under a non-C collation cannot serve.
    index("products_barcode_normalized_idx").on(t.barcodeNormalized),
    index("products_sku_normalized_idx").on(t.skuNormalized.op("text_pattern_ops")),
  ],
);

/** Product.variants: each keeps the id it had in Mongo. */
export const productVariants = table(
  "product_variants",
  {
    _id: idPk(),
    productId: idRef()
      .notNull()
      .references(() => products._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    name: text().notNull(),
    sku: text(),
    skuNormalized: text(),
    barcode: text(),
    barcodeNormalized: text(),
    barcodeFormat: text().$type<BarcodeFormat>(),
    barcodeSource: text().$type<BarcodeSource>(),
    price: money().notNull(),
    comparePrice: money(),
    /** Null: unknown; the product's cost is the fallback. */
    cost: money(),
    /** Cache: on hand across branches. The stock ledger writes it; may go below zero. */
    stock: qty().notNull().default(0),
    optionValues: jsonb().$type<VariantOptionValueJson[]>().notNull().default([]),
    image: text(),
    mediaId: text(),
    /** Null: the product's. */
    reorderLevel: qty(),
  },
  (t) => [
    oneOf("product_variants_barcode_format_check", t.barcodeFormat, BARCODE_FORMATS),
    oneOf("product_variants_barcode_source_check", t.barcodeSource, BARCODE_SOURCES),
    index("product_variants_product_id_position_idx").on(t.productId, t.position),
    index("product_variants_barcode_normalized_idx").on(t.barcodeNormalized),
    index("product_variants_sku_normalized_idx").on(t.skuNormalized.op("text_pattern_ops")),
  ],
);

/** Product.availableAt: the branches it is sold at. None sells it at every branch. */
export const productAvailableAt = table(
  "product_available_at",
  {
    productId: idRef()
      .notNull()
      .references(() => products._id, { onDelete: "cascade" }),
    locationId: idRef()
      .notNull()
      .references(() => locations._id),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ name: "product_available_at_pkey", columns: [t.productId, t.locationId] }),
    // The till's "sold at this branch" and the branch's delete guard.
    index("product_available_at_location_id_idx").on(t.locationId),
  ],
);

/** Product.branchPrices: a branch's own price, for the product (variant null) or one variant. */
export const productBranchPrices = table(
  "product_branch_prices",
  {
    _id: idPk(),
    productId: idRef()
      .notNull()
      .references(() => products._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    locationId: idRef()
      .notNull()
      .references(() => locations._id),
    /** Null: the product, and every variant without a price of its own here. */
    variantId: idRef().references(() => productVariants._id, { onDelete: "cascade" }),
    price: money().notNull(),
    /** Replaces the catalogue's compare-at price at the branch; null: none there. */
    comparePrice: money(),
  },
  (t) => [
    // One price per branch and variant (lib/products/branch-catalog.ts).
    unique("product_branch_prices_product_location_variant_key")
      .on(t.productId, t.locationId, t.variantId)
      .nullsNotDistinct(),
    index("product_branch_prices_location_id_idx").on(t.locationId),
  ],
);

/** Product.groupPrices: what a customer group pays, at every branch. */
export const productGroupPrices = table(
  "product_group_prices",
  {
    _id: idPk(),
    productId: idRef()
      .notNull()
      .references(() => products._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    // ON DELETE CASCADE: deleting a group does not ask about its prices, and
    // the Mongo code skipped a deleted group's prices and dropped them on the
    // product's next save.
    groupId: idRef()
      .notNull()
      .references((): AnyPgColumn => customerGroups._id, { name: "product_group_prices_group_id_fkey", onDelete: "cascade" }),
    /** Null: the product, and every variant without a price of its own for the group. */
    variantId: idRef().references(() => productVariants._id, { onDelete: "cascade" }),
    price: money().notNull(),
  },
  (t) => [
    // One price per group and variant (lib/customers/group-pricing.ts).
    unique("product_group_prices_product_group_variant_key")
      .on(t.productId, t.groupId, t.variantId)
      .nullsNotDistinct(),
    index("product_group_prices_group_id_idx").on(t.groupId),
  ],
);

/**
 * A combo's own settings, one row per `combo` product (docs/COMBO_PLAN.md
 * §4.2): how its price is set. `fixed` sells it at `products.price`;
 * `percent_off` at its parts' price today less `percent_off`, `products.price`
 * then being only that price as last worked out, for the lists and labels.
 * A combo holds no stock: a sale takes each part's from the shelf.
 */
export const productCombos = table(
  "product_combos",
  {
    productId: idRef()
      .primaryKey()
      .references(() => products._id, { onDelete: "cascade" }),
    priceMode: text().$type<ComboPriceMode>().notNull().default("fixed"),
    /** Percent off the parts' total, more than 0 and less than 100; null for a fixed price. */
    percentOff: rate(),
  },
  (t) => [
    oneOf("product_combos_price_mode_check", t.priceMode, COMBO_PRICE_MODES),
    check(
      "product_combos_percent_off_check",
      sql`(${t.priceMode} = 'percent_off') = (${t.percentOff} is not null) and (${t.percentOff} is null or (${t.percentOff} > 0 and ${t.percentOff} < 100))`,
    ),
  ],
);

/**
 * What one combo holds: so much of a product (or of one of its variants).
 * A part is goods or a service, never a gift card or another combo, and a
 * combo holds each item once (the product service checks the kinds). A
 * product or a variant a combo holds cannot be deleted (NO ACTION, and the
 * service refuses first with the combo's name: P11); archiving one stops the
 * combo selling.
 */
export const productComboItems = table(
  "product_combo_items",
  {
    _id: idPk(),
    comboProductId: idRef()
      .notNull()
      .references(() => productCombos.productId, { name: "product_combo_items_combo_product_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: "product_combo_items_product_id_fkey" }),
    /** Null for a product without variants; a product with them is held by one variant. */
    variantId: idRef().references(() => productVariants._id, { name: "product_combo_items_variant_id_fkey" }),
    /** Units of the part in one combo, in the part's own unit (2 L, 5 kg, 3 bars). */
    qty: qty().notNull(),
  },
  (t) => [
    uniqueIndex("product_combo_items_combo_position_key").on(t.comboProductId, t.position),
    // A combo holds an item once: 2 bottles of one oil are one row of qty 2.
    unique("product_combo_items_combo_item_key").on(t.comboProductId, t.productId, t.variantId).nullsNotDistinct(),
    // "Which combos hold this product, this variant": the delete and edit guards, the price follow-up.
    index("product_combo_items_product_id_idx").on(t.productId),
    index("product_combo_items_variant_id_idx").on(t.variantId).where(sql`${t.variantId} is not null`),
    check("product_combo_items_qty_check", sql`${t.qty} > 0`),
    check("product_combo_items_not_itself_check", sql`${t.productId} <> ${t.comboProductId}`),
  ],
);

/**
 * Posmic CG-37 (D-490): a product's pack units. Stock is kept in the product's own unit (the base, `products.unit_id`); a pack
 * is another unit of the units list holding `factor` base units (a carton of 24 pieces), for the product (`variant_id` null:
 * every variant without a pack of that unit of its own) or one variant. It may carry its own barcode (in `barcode_registry`
 * beside the product's, once across the catalogue), its own price (null: the base price × factor, a branch's and a customer
 * group's included) and says whether it is bought, sold and bought by default. A document line names it without a foreign
 * key and keeps its own snapshot, so a pack can be removed.
 */
export const productUnits = table(
  "product_units",
  {
    _id: idPk(),
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { onDelete: "cascade" }),
    /** Null: the product's pack, which every variant without its own of the unit follows. */
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    unitId: idRef()
      .notNull()
      .references((): AnyPgColumn => units._id),
    /** Base units in one pack (a counted unit any, a unit of the base's dimension its measure). */
    factor: qty().notNull(),
    barcode: text(),
    barcodeNormalized: text(),
    /** One pack's own price; null: the base price × factor. */
    price: money(),
    buy: boolean().notNull().default(true),
    sell: boolean().notNull().default(true),
    /** The unit a purchase line starts in; at most one per product and variant. */
    defaultBuy: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    // A unit once per product and variant.
    unique("product_units_product_variant_unit_key").on(t.productId, t.variantId, t.unitId).nullsNotDistinct(),
    uniqueIndex("product_units_product_position_key").on(t.productId, t.position),
    uniqueIndex("product_units_default_buy_key")
      .on(t.productId, sql`coalesce(${t.variantId}, '')`)
      .where(sql`${t.defaultBuy}`),
    index("product_units_barcode_normalized_idx").on(t.barcodeNormalized),
    index("product_units_unit_id_idx").on(t.unitId),
    check("product_units_factor_check", sql`${t.factor} > 0 and ${t.factor} <= 1000000000`),
    check("product_units_price_check", sql`${t.price} is null or ${t.price} >= 0`),
    check("product_units_use_check", sql`(${t.buy} or ${t.sell}) and (not ${t.defaultBuy} or ${t.buy})`),
  ],
);

/**
 * Every barcode in the catalogue, once: the unique `value_normalized` makes
 * "a barcode exists once across products and variants" a database fact.
 * Written only by lib/products/barcode-registry.ts, in the product's
 * transaction.
 */
export const barcodeRegistry = table(
  "barcode_registry",
  {
    _id: idPk(),
    value: text().notNull(),
    /** Upper case. */
    valueNormalized: text().notNull(),
    productId: idRef()
      .notNull()
      .references(() => products._id, { onDelete: "cascade" }),
    /** Null: the product's own barcode. */
    variantId: idRef().references(() => productVariants._id, { onDelete: "cascade" }),
    /**
     * Posmic CG-37 (D-490): a pack's barcode (`product_units`), written by the pack units store; null: the product's or a
     * variant's own. The product's own registry writes leave these rows alone. It goes with its pack.
     */
    productUnitId: idRef().references((): AnyPgColumn => productUnits._id, { onDelete: "cascade" }),
    format: text().$type<BarcodeFormat>().notNull(),
    source: text().$type<BarcodeSource>(),
    active: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    oneOf("barcode_registry_format_check", t.format, BARCODE_FORMATS),
    oneOf("barcode_registry_source_check", t.source, BARCODE_SOURCES),
    uniqueIndex("barcode_registry_value_normalized_key").on(t.valueNormalized),
    index("barcode_registry_product_id_variant_id_idx").on(t.productId, t.variantId),
  ],
);

// ── Invoice templates ────────────────────────────────────────────────────────

/**
 * A printable design for the till's receipt or a sale's A4 invoice. The
 * design is JSONB; its contract is lib/invoice-templates/schema.ts, which
 * every write goes through.
 */
export const invoiceTemplates = table(
  "invoice_templates",
  {
    _id: idPk(),
    /** Fixed after the first save. */
    category: text().$type<TemplateCategory>().notNull(),
    name: text().notNull(),
    /** The name as uniqueness compares it (`templateNameKey`). */
    nameKey: text().notNull(),
    isDefault: boolean().notNull().default(false),
    presetKey: text(),
    locale: text().$type<TemplateLocale>().notNull().default("en"),
    canvas: jsonb().$type<unknown>().notNull(),
    format: jsonb().$type<unknown>().notNull(),
    elements: jsonb().$type<unknown[]>().notNull().default([]),
    /** Compare-and-set counter: a save names the version it edited. */
    version: integer().notNull().default(1),
    /** No database default: the service writes `SCHEMA_VERSION` (lib/invoice-templates/types.ts). */
    schemaVersion: integer().notNull(),
    // A user id as plain text, no foreign key: as in Mongo, removing a staff
    // member leaves the templates they touched as they are.
    createdBy: text(),
    updatedBy: text(),
    ...timestamps(),
  },
  (t) => [
    oneOf("invoice_templates_category_check", t.category, TEMPLATE_CATEGORIES),
    oneOf("invoice_templates_locale_check", t.locale, TEMPLATE_LOCALES),
    // One name per category, whatever its case.
    uniqueIndex("invoice_templates_category_name_key").on(t.category, t.nameKey),
    // One default per category (Mongo: "one_default_per_category").
    uniqueIndex("invoice_templates_one_default_per_category_key").on(t.category).where(sql`${t.isDefault}`),
  ],
);
