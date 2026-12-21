import { BARCODE_FORMATS, BARCODE_SOURCES } from "@/lib/barcode/standards";
import { RecordValidationError } from "@/lib/catalog/db-helpers";
import { MAX_GROUP_PRICES } from "@/lib/customers/group-pricing";
import { MAX_BRANCH_PRICES } from "@/lib/products/branch-catalog";
import { MAX_PRODUCT_MEDIA } from "@/lib/products/media-limits";
import { PRODUCT_KINDS, PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { PRODUCT_SIZE_MAX } from "@/lib/pos/product-size";
import { MAX_EXPIRY_ALERT_DAYS, MAX_SHELF_LIFE_DAYS } from "@/lib/inventory/batch-number";

/**
 * The stored product's own rules, which Mongoose applied on every product
 * save (models/product.model.ts): text trimmed and upper-cased where the
 * schema said so, a new product's defaults, and the validators — with
 * Mongoose's own paths (`variants.0.name`) and messages, so a refused save
 * reads exactly as it did. The product service runs these on the whole
 * document before it writes: on a create as `product.validate()` did, on an
 * update as `runValidators` did over the fields it sets.
 *
 * The zod request schemas (lib/products/product-schema.ts) catch nearly all
 * of this first; these are what is left for a document the service builds
 * itself — a variant named from its option values, a merged update.
 */

type Loose = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Casting: what the schema's `trim` and `uppercase` did to every value set
// ---------------------------------------------------------------------------

const trim = (value: unknown) => (typeof value === "string" ? value.trim() : value);
const upper = (value: unknown) => (typeof value === "string" ? value.trim().toUpperCase() : value);

function castFields(target: Loose, fields: Record<string, (value: unknown) => unknown>): void {
  for (const [field, cast] of Object.entries(fields)) {
    if (target[field] !== undefined && target[field] !== null) target[field] = cast(target[field]);
  }
}

const each = (list: unknown, apply: (entry: Loose) => void) => {
  if (Array.isArray(list)) for (const entry of list) if (entry && typeof entry === "object") apply(entry as Loose);
};

/** Trims and upper-cases what the schema did, in place. */
export function castProductDocument(doc: Loose): void {
  castFields(doc, { name: trim, description: trim, notes: trim, size: trim, sku: upper, skuNormalized: upper, barcode: trim, barcodeNormalized: upper });
  each(doc.media, (media) => castFields(media, { filename: trim, alt: trim, embedId: trim }));
  each(doc.options, (option) => {
    castFields(option, { name: trim });
    each(option.values, (value) => castFields(value, { value: trim, colorCode: trim }));
  });
  each(doc.variants, (variant) => {
    castFields(variant, { name: trim, sku: upper, skuNormalized: upper, barcode: trim, barcodeNormalized: upper });
    each(variant.optionValues, (value) => castFields(value, { colorCode: trim }));
  });
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const PRODUCT_DEFAULTS: Record<string, () => unknown> = {
  kind: () => "stock",
  status: () => "active",
  categoryId: () => null,
  brandId: () => null,
  unitId: () => null,
  taxGroupId: () => null,
  chargeTax: () => true,
  trackStock: () => true,
  hideOnKiosk: () => false,
  allowNegative: () => false,
  trackBatches: () => false,
  defaultSupplierId: () => null,
  availableAt: () => [],
  branchPrices: () => [],
  groupPrices: () => [],
  options: () => [],
  variants: () => [],
  media: () => [],
  images: () => [],
  tags: () => [],
};

function applyDefaults(target: Loose, defaults: Record<string, () => unknown>): void {
  for (const [field, value] of Object.entries(defaults)) if (target[field] === undefined) target[field] = value();
}

/**
 * The defaults of what a product's lists hold (a media entry's type, an
 * option's values…): set on every save, as Mongoose cast each entry.
 */
export function applyEntryDefaults(doc: Loose): void {
  each(doc.media, (media) => applyDefaults(media, { type: () => "image", position: () => 0 }));
  each(doc.options, (option) => {
    applyDefaults(option, { values: () => [], position: () => 0 });
    each(option.values, (value) => applyDefaults(value, { position: () => 0 }));
  });
  each(doc.variants, (variant) => applyDefaults(variant, { optionValues: () => [] }));
  each(doc.branchPrices, (price) => applyDefaults(price, { variantId: () => null }));
  each(doc.groupPrices, (price) => applyDefaults(price, { variantId: () => null }));
}

/** A new product's defaults: what `new Product(…)` filled in. */
export function applyProductDefaults(doc: Loose): void {
  applyDefaults(doc, PRODUCT_DEFAULTS);
  applyEntryDefaults(doc);
}

// ---------------------------------------------------------------------------
// Validators, with Mongoose's messages
// ---------------------------------------------------------------------------

const missing = (value: unknown) => value === undefined || value === null || value === "";

/** `{VALUE}` as Mongoose wrote it: a long string cut to 30 characters. */
function shown(value: unknown): string {
  const text = String(value);
  return typeof value === "string" && text.length > 30 ? `${text.slice(0, 30)}...` : text;
}

type Rule = (value: unknown, leaf: string) => string | null;

const required =
  (message?: string): Rule =>
  (value, leaf) =>
    missing(value) ? (message ?? `Path \`${leaf}\` is required.`) : null;

const requiredNumber =
  (message?: string): Rule =>
  (value, leaf) =>
    value === undefined || value === null ? (message ?? `Path \`${leaf}\` is required.`) : null;

const min =
  (limit: number, message?: string): Rule =>
  (value, leaf) =>
    typeof value === "number" && value < limit
      ? (message ?? `Path \`${leaf}\` (${shown(value)}) is less than minimum allowed value (${limit}).`)
      : null;

const max =
  (limit: number, message?: string): Rule =>
  (value, leaf) =>
    typeof value === "number" && value > limit
      ? (message ?? `Path \`${leaf}\` (${shown(value)}) is more than maximum allowed value (${limit}).`)
      : null;

const maxLength =
  (limit: number, message?: string): Rule =>
  (value, leaf) =>
    typeof value === "string" && value.length > limit
      ? (message ?? `Path \`${leaf}\` (\`${shown(value)}\`, length ${value.length}) is longer than the maximum allowed length (${limit}).`)
      : null;

const oneOf =
  (values: readonly string[]): Rule =>
  (value, leaf) =>
    value === undefined || value === null || values.includes(value as string)
      ? null
      : `\`${shown(value)}\` is not a valid enum value for path \`${leaf}\`.`;

const listOf =
  (limit: number, message: string): Rule =>
  (value) =>
    Array.isArray(value) && value.length > limit ? message : null;

/** Path → rules, in the schema's order. A path's first failing rule is its message. */
type Rules = Record<string, Rule[]>;

const PRODUCT_RULES: Rules = {
  name: [required("Product name is required"), maxLength(200, "Product name cannot exceed 200 characters")],
  kind: [oneOf(PRODUCT_KINDS), required()],
  status: [oneOf(PRODUCT_STATUSES), required()],
  description: [maxLength(5000, "Description cannot exceed 5000 characters")],
  notes: [maxLength(2000, "Notes cannot exceed 2000 characters")],
  size: [maxLength(PRODUCT_SIZE_MAX, `Size cannot exceed ${PRODUCT_SIZE_MAX} characters`)],
  barcodeFormat: [oneOf(BARCODE_FORMATS)],
  barcodeSource: [oneOf(BARCODE_SOURCES)],
  loyaltyEarnPercent: [min(0, "Loyalty points cannot be below 0%"), max(100, "Loyalty points cannot be above 100%")],
  reorderLevel: [min(0, "Reorder level cannot be negative")],
  shelfLifeDays: [min(1, "Shelf life is at least 1 day"), max(MAX_SHELF_LIFE_DAYS, `Shelf life is at most ${MAX_SHELF_LIFE_DAYS} days`)],
  expiryAlertDays: [min(1, "Alert at least 1 day before"), max(MAX_EXPIRY_ALERT_DAYS, `Alert at most ${MAX_EXPIRY_ALERT_DAYS} days before`)],
  price: [requiredNumber("Price is required"), min(0, "Price cannot be negative")],
  comparePrice: [min(0, "Compare price cannot be negative")],
  cost: [min(0, "Cost cannot be negative")],
  branchPrices: [listOf(MAX_BRANCH_PRICES, `A product holds at most ${MAX_BRANCH_PRICES} branch prices`)],
  groupPrices: [listOf(MAX_GROUP_PRICES, `A product holds at most ${MAX_GROUP_PRICES} customer group prices`)],
  media: [listOf(MAX_PRODUCT_MEDIA, `A product can hold at most ${MAX_PRODUCT_MEDIA} media files`)],
};

const PRICE_RANGE_RULES: Rules = { min: [min(0)], max: [min(0)] };

const BRANCH_PRICE_RULES: Rules = {
  locationId: [required()],
  price: [requiredNumber(), min(0)],
  comparePrice: [min(0)],
};

const GROUP_PRICE_RULES: Rules = { groupId: [required()], price: [requiredNumber(), min(0)] };

const OPTION_RULES: Rules = { _id: [required()], name: [required()] };
const OPTION_VALUE_RULES: Rules = { _id: [required()], value: [required()] };

const VARIANT_RULES: Rules = {
  name: [required(), maxLength(200)],
  barcodeFormat: [oneOf(BARCODE_FORMATS)],
  barcodeSource: [oneOf(BARCODE_SOURCES)],
  price: [requiredNumber(), min(0)],
  comparePrice: [min(0)],
  cost: [min(0)],
  reorderLevel: [min(0)],
};
const VARIANT_OPTION_VALUE_RULES: Rules = { optionId: [required()], valueId: [required()], value: [required()] };

const MEDIA_RULES: Rules = {
  _id: [required()],
  type: [oneOf(["image", "video", "external_video"]), required()],
  url: [required()],
  alt: [maxLength(300)],
  provider: [oneOf(["youtube", "vimeo"])],
};

function check(target: Loose, rules: Rules, prefix: string, errors: Array<[string, string]>): void {
  for (const [field, list] of Object.entries(rules)) {
    for (const rule of list) {
      const message = rule(target[field], field);
      if (message) {
        errors.push([`${prefix}${field}`, message]);
        break;
      }
    }
  }
}

function checkEach(list: unknown, prefix: string, visit: (entry: Loose, path: string) => void): void {
  if (!Array.isArray(list)) return;
  list.forEach((entry, index) => {
    if (entry && typeof entry === "object") visit(entry as Loose, `${prefix}.${index}.`);
  });
}

/**
 * What a product document breaks, path → message, in the order Mongoose
 * reported them: the price range, then each list's entries, then the
 * product's own fields.
 */
export function productValidationErrors(doc: Loose): Array<[string, string]> {
  const errors: Array<[string, string]> = [];
  const range = doc.priceRange;
  if (range && typeof range === "object") check(range as Loose, PRICE_RANGE_RULES, "priceRange.", errors);
  checkEach(doc.branchPrices, "branchPrices", (entry, path) => check(entry, BRANCH_PRICE_RULES, path, errors));
  checkEach(doc.groupPrices, "groupPrices", (entry, path) => check(entry, GROUP_PRICE_RULES, path, errors));
  checkEach(doc.options, "options", (option, path) => {
    check(option, OPTION_RULES, path, errors);
    checkEach(option.values, `${path}values`, (value, valuePath) => check(value, OPTION_VALUE_RULES, valuePath, errors));
  });
  checkEach(doc.variants, "variants", (variant, path) => {
    check(variant, VARIANT_RULES, path, errors);
    checkEach(variant.optionValues, `${path}optionValues`, (value, valuePath) =>
      check(value, VARIANT_OPTION_VALUE_RULES, valuePath, errors),
    );
  });
  checkEach(doc.media, "media", (media, path) => check(media, MEDIA_RULES, path, errors));
  check(doc, PRODUCT_RULES, "", errors);
  return errors;
}

/**
 * Refuses a product document that breaks the stored product's rules, as
 * Mongoose's ValidationError did: one 400 naming every path. `first` comes
 * before the rest — the duplicate barcodes the save hook found.
 */
export function assertProductDocument(doc: Loose, first: Array<[string, string]> = []): void {
  const errors = [...first, ...productValidationErrors(doc)];
  if (errors.length === 0) return;
  const byPath: Record<string, string[]> = {};
  for (const [path, message] of errors) byPath[path] ??= [message];
  throw new RecordValidationError(byPath);
}
