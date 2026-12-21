import { generateId as generateOptionId } from "@/components/catalog/option-helpers";
import { generateSku } from "@/lib/products/codes";

/**
 * The product form's variants manager: its props contract and the pure
 * helpers behind it (combinations, merging after an option edit, grouping,
 * generated SKUs and barcodes). Kept free of React so it is unit-tested
 * without a browser.
 *
 * Stock is not edited here. It moves only through the stock ledger; a variant
 * may carry a read-only `stock` cache to display, never an input.
 */

// Types
export interface OptionValue {
  id: string;
  value: string;
  colorCode?: string;
  position: number;
}

export interface ProductOption {
  id: string;
  name: string;
  values: OptionValue[];
  position: number;
}

export interface VariantOptionValue {
  optionId: string;
  optionName: string;
  valueId: string;
  value: string;
  colorCode?: string;
}

export interface ProductVariant {
  /** Client key: the stored ObjectId string for a saved variant, a generated id otherwise. */
  id: string;
  /** Set for a variant loaded from the server (its stored _id); absent for a new one. */
  storedId?: string;
  optionValues: VariantOptionValue[];
  name: string;
  sku: string;
  barcode?: string;
  barcodeFormat?: "ean13" | "upca" | "gtin14" | "code128";
  barcodeSource?: "manufacturer" | "gs1" | "internal";
  price: number;
  comparePrice?: number;
  /** Absent = unknown (never 0 by default). Hidden entirely when canViewCost is false. */
  cost?: number;
  /** Per-variant reorder point; absent falls back to the product's. */
  reorderLevel?: number;
  mediaId?: string;
  /** Read-only stock cache across branches, for display only. */
  stock?: number;
}

export interface MediaItem {
  _id: string;
  url: string;
  alt?: string;
}

export interface VariantsManagerProps {
  options: ProductOption[];
  onOptionsChange: (options: ProductOption[]) => void;
  variants: ProductVariant[];
  onVariantsChange: (variants: ProductVariant[]) => void;
  mediaItems?: MediaItem[];
  /** Price a newly generated variant starts at. */
  defaultPrice?: number;
  /** products.view_cost: without it, no cost column or input at all. */
  canViewCost?: boolean;
  /** The business currency symbol for money inputs. */
  currencySymbol?: string;
  /** SKU prefix for generated variant SKUs (the product's SKU). */
  skuBase?: string;
}

export const MAX_OPTION_COUNT = 5;

/**
 * The option-name field's placeholder per position: the translation key (under
 * `catalog.variants.`) and its English. Past the list it reads "Option N".
 */
// i18n-keys: catalog.variants.placeholderSize, catalog.variants.placeholderColor, catalog.variants.placeholderMaterial, catalog.variants.placeholderStyle, catalog.variants.placeholderPattern, catalog.variants.placeholderOption
const OPTION_NAME_PLACEHOLDERS = [
  { key: "placeholderSize", fallback: "Size" },
  { key: "placeholderColor", fallback: "Color" },
  { key: "placeholderMaterial", fallback: "Material" },
  { key: "placeholderStyle", fallback: "Style" },
  { key: "placeholderPattern", fallback: "Pattern" },
] as const;

/** Group key for a variant that has no value for the group-by option. */
export const OTHER_GROUP = "Other";
/** Group key when there is no option to group by. */
export const ALL_VARIANTS_GROUP = "All variants";

const MAX_SKU_LENGTH = 100;

// Utility functions

/**
 * A fresh id for an option, a value or a new variant. Never `crypto.randomUUID`
 * alone: a till opened over plain http by IP address is not a secure context,
 * and the editor would throw on the first option added (the catalogue's
 * helper carries the fallback).
 */
export function generateId(): string {
  return generateOptionId();
}

export function getOptionNamePlaceholder(index: number): string {
  return OPTION_NAME_PLACEHOLDERS[index]?.fallback || `Option ${index + 1}`;
}

/** The placeholder as a translation: key under `catalog.variants.`, English, values. */
export function optionNamePlaceholderMessage(index: number): {
  key: string;
  fallback: string;
  values?: Record<string, number>;
} {
  const known = OPTION_NAME_PLACEHOLDERS[index];
  if (known) return { key: known.key, fallback: known.fallback };
  return {
    key: "placeholderOption",
    fallback: "Option {number}",
    values: { number: index + 1 },
  };
}

/** A `#rrggbb` colour code. */
export function isHexColor(value: string | undefined): value is string {
  return Boolean(value && /^#[0-9a-f]{6}$/i.test(value));
}

function getVariantSkuSource(variant: ProductVariant): string {
  const optionSource = variant.optionValues
    .map((optionValue) => optionValue.value)
    .filter(Boolean)
    .join(" ");
  return optionSource || variant.name || "Variant";
}

/** One option value as a SKU segment: accents folded, A–Z and 0–9 only. */
function skuSegment(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
}

function randomSkuSuffix(): string {
  return Math.random().toString(16).substring(2, 6).toUpperCase().padEnd(4, "0");
}

/**
 * A SKU for one variant. With the product's SKU as `skuBase` it reads
 * `BASE-RED-L` (each option value as a segment, so it is the same every time
 * it is generated); without one it keeps segments that start with a digit or uses three-letter
 * prefixes with a random suffix ("30 Black" → "30-BLA-8A3F").
 * `taken` keeps it unique inside the product.
 */
export function generateVariantSku(
  variant: ProductVariant,
  skuBase?: string,
  taken?: ReadonlySet<string>,
): string {
  const base = skuBase?.trim();
  let candidate: string;
  if (base) {
    const segments = variant.optionValues
      .map((optionValue) => skuSegment(optionValue.value))
      .filter(Boolean)
      .join("-");
    candidate = `${base}-${segments || randomSkuSuffix()}`.slice(0, MAX_SKU_LENGTH);
  } else {
    const segments = variant.optionValues
      .map((optionValue) => skuSegment(optionValue.value))
      .filter(Boolean)
      .map((segment) => (/^[0-9]/.test(segment) ? segment : segment.slice(0, 3)))
      .join("-");
    candidate = segments
      ? `${segments.slice(0, MAX_SKU_LENGTH - 5)}-${randomSkuSuffix()}`
      : generateSku(getVariantSkuSource(variant));
  }
  if (!taken) return candidate;
  return uniqueSku(candidate, taken);
}

/** `candidate`, or `candidate-2`, `-3`… when another variant already holds it. */
function uniqueSku(candidate: string, taken: ReadonlySet<string>): string {
  const isTaken = (sku: string) => taken.has(sku.toLowerCase());
  if (!isTaken(candidate)) return candidate;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const next = `${candidate.slice(0, MAX_SKU_LENGTH - suffix.length)}${suffix}`;
    if (!isTaken(next)) return next;
  }
  return `${candidate.slice(0, MAX_SKU_LENGTH - 5)}-${randomSkuSuffix()}`;
}

/** The SKUs the product's variants hold (lower-cased), less one variant's. */
export function collectVariantSkus(
  variants: ProductVariant[],
  exceptVariantId?: string,
): Set<string> {
  return new Set(
    variants
      .filter((variant) => variant.id !== exceptVariantId)
      .map((variant) => variant.sku?.trim().toLowerCase())
      .filter((sku): sku is string => Boolean(sku)),
  );
}

export function collectVariantBarcodes(
  variants: ProductVariant[],
  exceptVariantId?: string,
): Set<string> {
  return new Set(
    variants
      .filter((variant) => variant.id !== exceptVariantId)
      .map((variant) => variant.barcode?.trim())
      .filter((barcode): barcode is string => Boolean(barcode)),
  );
}

/**
 * Every combination of the options' values, in option then value order.
 *
 * An option counts once it has values, named or not: the name is often cleared
 * mid-rename (select all, retype), and dropping the option's dimension for
 * that moment would drop every saved variant with it.
 */
export function generateAllCombinations(options: ProductOption[]): ProductVariant[] {
  const validOptions = options
    .filter((o) => o.values.length > 0)
    .sort((a, b) => a.position - b.position);

  if (validOptions.length === 0) {
    return [];
  }

  let combinations: ProductVariant[] = [];

  for (const option of validOptions) {
    const sortedValues = [...option.values].sort(
      (a, b) => a.position - b.position,
    );
    const optionValueOf = (value: OptionValue): VariantOptionValue => ({
      optionId: option.id,
      optionName: option.name,
      valueId: value.id,
      value: value.value,
      ...(isHexColor(value.colorCode) ? { colorCode: value.colorCode } : {}),
    });

    if (combinations.length === 0) {
      combinations = sortedValues.map((v) => ({
        id: v.id,
        optionValues: [optionValueOf(v)],
        name: v.value,
        sku: "",
        price: 0,
      }));
    } else {
      const newCombinations: ProductVariant[] = [];
      for (const combo of combinations) {
        for (const value of sortedValues) {
          newCombinations.push({
            id: `${combo.id}_${value.id}`,
            optionValues: [...combo.optionValues, optionValueOf(value)],
            name: [
              ...combo.optionValues.map((ov) => ov.value),
              value.value,
            ].join(" / "),
            sku: "",
            price: 0,
          });
        }
      }
      combinations = newCombinations;
    }
  }

  return combinations;
}

/** Which values a variant combines, independent of the options' order. */
export function variantCombinationKey(optionValues: VariantOptionValue[]): string {
  return optionValues
    .map((ov) => ov.valueId)
    .sort()
    .join("|");
}

/**
 * The freshly generated combinations, each carrying over the variant that
 * already had the same values: its id and stored id (so a saved variant is
 * updated, not replaced), SKU, barcode, prices, cost, reorder level, picture
 * and stock cache. Only the option values and the derived name follow the
 * edit. A new combination starts at `defaultPrice` with no cost (unknown).
 */
export function mergeVariants(
  newCombinations: ProductVariant[],
  existingVariants: ProductVariant[],
  defaultPrice: number,
): ProductVariant[] {
  const existingMap = new Map<string, ProductVariant>();

  for (const variant of existingVariants) {
    existingMap.set(variantCombinationKey(variant.optionValues), variant);
  }

  return newCombinations.map((combo) => {
    const existing = existingMap.get(variantCombinationKey(combo.optionValues));

    if (existing) {
      return {
        ...existing,
        optionValues: combo.optionValues,
        name: combo.name,
      };
    }

    return { ...combo, price: defaultPrice };
  });
}

export function groupVariantsByOption(
  variants: ProductVariant[],
  optionId: string,
): Map<string, ProductVariant[]> {
  const groups = new Map<string, ProductVariant[]>();

  for (const variant of variants) {
    const optionValue = variant.optionValues.find(
      (ov) => ov.optionId === optionId,
    );
    const groupKey = optionValue?.value || OTHER_GROUP;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
    }
    groups.get(groupKey)!.push(variant);
  }

  return groups;
}

/**
 * The stock cache summed for display, or `undefined` when none of the
 * variants carries one. Display only: nothing is decided on it.
 */
export function sumVariantStock(variants: ProductVariant[]): number | undefined {
  let total: number | undefined;
  for (const variant of variants) {
    if (typeof variant.stock === "number" && Number.isFinite(variant.stock)) {
      total = (total ?? 0) + variant.stock;
    }
  }
  return total;
}
