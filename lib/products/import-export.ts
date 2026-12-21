import "server-only";

import { and, asc, desc, eq, exists, ilike, or } from "drizzle-orm";
import { ApiError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { brandMatchKeys } from "@/lib/catalog/brands";
import { escapeLike, RecordValidationError } from "@/lib/catalog/db-helpers";
import { slugify } from "@/lib/catalog/slug";
import { csvFileResponse, csvLine, datedCsvFilename, parseCsv } from "@/lib/catalog/csv";
import { inspectBarcode, BARCODE_FORMATS, BARCODE_SOURCES } from "@/lib/barcode/standards";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import { db } from "@/lib/pg/client";
import { brands, categories, products, productVariants, units, type ProductMediaJson } from "@/lib/pg/schema";
import { MAX_IMPORT_ROWS } from "@/lib/products/import-limits";
import { MAX_PRODUCT_MEDIA } from "@/lib/products/media-limits";
import { stockWithin } from "@/lib/products/product-branch-stock";
import { PRODUCT_KINDS, PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { loadProduct, loadProducts, type ProductComboRecord, type ProductRecord } from "@/lib/products/product-record";
import type { ProductInput, ProductUpdateInput } from "@/lib/products/product-schema";
import { ProductInputSchema, UpdateProductSchema } from "@/lib/products/product-schema";
import { createProduct, updateProduct, type ProductListFilter, type ProductServiceContext } from "@/lib/products/product-service";
import { COMBO_PRICE_MODES } from "@/lib/sales/combo-pricing";
import { createDetailsReader, createDeviceReader, detailCells, detailColumnOf, importDetailColumns, saveRowMedicine, saveRowSpec } from "@/lib/products/product-import-details";
import { taxGroupLabels } from "@/lib/tax/tax-data";

/**
 * The product file: export and import, one row per product. main-app's
 * lib/products/import-export.ts (the CSV half) on this product model: no
 * sellers, slugs, shipping or storefront columns; the ERP's unit, tax group,
 * kind, stock policy and reorder level instead. Variants and options travel
 * as JSON cells, as main-app's do.
 *
 * The rules main-app learned, kept:
 * - **Blank = keep.** An empty cell means "no value": a new product takes the
 *   default and an existing one keeps what it has.
 * - **A value that does not parse is an error for that row**, never a silent
 *   default ("1,299.00" is not a price of 0).
 * - **The product a row describes**: by `id`, then `sku`, then `barcode`.
 *   The first key that finds something wins; a SKU two products share is
 *   refused rather than guessed.
 * - **Categories, brands, units and tax groups must exist**: a spreadsheet
 *   cannot say where in the tree a new category would go, so a row naming an
 *   unknown one fails with what to do.
 * - **Variants keep their identity** when a re-import describes them again
 *   (same option values): ids, barcodes and stock caches are not renewed.
 * - **Images keep their media entries**: a URL listed again keeps its id (a
 *   variant's picture points at it); videos stay after the images.
 * - Every write goes through the product service, so an imported row obeys
 *   exactly what the editor's save obeys (barcode registry, transaction).
 * - Stock is exported as a read-only column and never imported: stock moves
 *   through the stock ledger (opening stock is I1's import).
 * - **A combo's parts travel by SKU** (docs/COMBO_PLAN.md §6 Phase 4B):
 *   `comboItems` is `[{"sku":"RICE-5KG","qty":1}]`, a variant by its own SKU;
 *   a part without a SKU by its id from an export (`{"id":…,"variantId":…}`).
 *   The parts may be rows earlier in the same file. A combo row leaves the
 *   fields a combo keeps none of (stock, tax, batches) empty.
 */

const EXPORT_COLUMNS = [
  "id",
  "name",
  "kind",
  "status",
  "sku",
  "barcode",
  "barcodeFormat",
  "barcodeSource",
  "category",
  "brand",
  "unit",
  "price",
  "comparePrice",
  "cost",
  "chargeTax",
  "taxGroup",
  "trackStock",
  "hide_on_kiosk",
  "allowNegative",
  // G11: keep units by batch with an expiry.
  "trackBatches",
  // Days a batch keeps from the day it was made.
  "shelfLifeDays",
  // Days before a batch's expiry its alert starts.
  "expiryAlertDays",
  "reorderLevel",
  "description",
  "notes",
  "amount",
  "tags",
  "images",
  "options",
  "variants",
  // A combo's price mode, percent off and parts (docs/COMBO_PLAN.md §4.2).
  "comboPriceMode",
  "comboPercentOff",
  "comboItems",
  "stock",
] as const;

type ExportColumn = (typeof EXPORT_COLUMNS)[number];

/** Written for whoever opens the export; the import never reads them. */
const EXPORT_ONLY_COLUMNS = new Set<string>(["stock"]);

const IMPORT_COLUMNS = EXPORT_COLUMNS.filter((column) => !EXPORT_ONLY_COLUMNS.has(column));

function columnKey(header: string) {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Header spelling → column. Case, spaces, `_` and `-` never matter, so
 * "Compare Price", "compare_price" and "comparePrice" are the same column; the
 * aliases cover the names other systems' exports use.
 */
const COLUMN_BY_KEY = new Map<string, string>([
  ...IMPORT_COLUMNS.map((column): [string, string] => [columnKey(column), column]),
  ["title", "name"],
  ["image", "images"],
  ["packsize", "amount"],
  ["size", "amount"],
  ["categoryname", "category"],
  ["brandname", "brand"],
  ["unitsymbol", "unit"],
  ["taxclass", "taxGroup"],
  ["trackquantity", "trackStock"],
  ["inventorytracked", "trackStock"],
  ["combomode", "comboPriceMode"],
  ["combopercent", "comboPercentOff"],
  ["comboparts", "comboItems"],
]);

const EXPORT_ONLY_KEYS = new Set([...EXPORT_ONLY_COLUMNS].map(columnKey));

/** A row needs one of these to either create (name) or find (the rest) a product. */
const ROW_KEY_COLUMNS = new Set(["name", "id", "sku", "barcode"]);

const TRUE_VALUES = new Set(["true", "1", "yes", "y", "on"]);
const FALSE_VALUES = new Set(["false", "0", "no", "n", "off"]);

// ============================================
// Export
// ============================================

type Named = { _id: string; name: string };

function joinList(values?: string[]) {
  return values?.filter(Boolean).join("|") ?? "";
}

function numberCell(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

function categoryLabels(rows: Array<Named & { parentId?: string | null }>): Map<string, string> {
  const byId = new Map(rows.map((row) => [String(row._id), row]));
  const labels = new Map<string, string>();
  for (const row of rows) {
    const names = [row.name];
    let parent = row.parentId ? byId.get(String(row.parentId)) : undefined;
    while (parent && names.length < 5) {
      names.unshift(parent.name);
      parent = parent.parentId ? byId.get(String(parent.parentId)) : undefined;
    }
    labels.set(String(row._id), names.join(" > "));
  }
  return labels;
}

/** The export as a CSV download. `canViewCost` leaves the cost columns empty without it. */
export async function productsCsvResponse(
  /** The list's filter (`buildProductListFilter`, lib/products/product-service.ts). */
  filter: ProductListFilter,
  /** `locationIds` (G4): a viewer limited to some branches gets their stock in the column, not every branch's. */
  options: { canViewCost?: boolean; limit?: number; locationIds?: readonly string[] | null } = {},
): Promise<{ response: Response; rowCount: number }> {
  const [matched, categoryRows, brandRows, unitRows, groups] = await Promise.all([
    db
      .select({ _id: products._id })
      .from(products)
      .where(filter)
      .orderBy(desc(products.createdAt), desc(products._id))
      .limit(options.limit ?? 5000),
    db.select({ _id: categories._id, name: categories.name, parentId: categories.parentId }).from(categories),
    db.select({ _id: brands._id, name: brands.name }).from(brands),
    db.select({ _id: units._id, name: units.name, symbol: units.symbol }).from(units),
    taxGroupLabels(),
  ]);
  // Newest first, as the list reads.
  const order = new Map(matched.map((row, index) => [row._id, index]));
  const found = (await loadProducts(matched.map((row) => row._id))).sort((a, b) => (order.get(a._id) ?? 0) - (order.get(b._id) ?? 0));
  const categoryPath = categoryLabels(categoryRows);
  const brandName = new Map(brandRows.map((row) => [row._id, row.name]));
  const unitSymbol = new Map(unitRows.map((row) => [row._id, row.symbol]));
  const groupLabel = new Map(groups.map((row) => [row._id, row.code || row.name]));
  const scopedStock = options.locationIds ? await stockWithin(found.map((product) => product._id), options.locationIds) : null;
  const comboItemsCell = await comboItemsWriter(found);

  // Posmic D-837: a pharmacy's medicine columns follow the common ones.
  const details = await detailCells(found.map((product) => product._id));
  const rows = found.map((product): Record<ExportColumn, string> => {
    const combo = product.kind === "combo";
    return {
      id: String(product._id),
      name: product.name,
      kind: product.kind ?? "stock",
      status: product.status,
      sku: product.sku ?? "",
      barcode: product.barcode ?? "",
      barcodeFormat: product.barcodeFormat ?? "",
      barcodeSource: product.barcodeSource ?? "",
      category: product.categoryId ? (categoryPath.get(String(product.categoryId)) ?? "") : "",
      brand: product.brandId ? (brandName.get(String(product.brandId)) ?? "") : "",
      unit: product.unitId ? (unitSymbol.get(String(product.unitId)) ?? "") : "",
      price: numberCell(product.price),
      comparePrice: numberCell(product.comparePrice),
      cost: options.canViewCost ? numberCell(product.cost) : "",
      // A combo's stock, tax and batches are its parts' (P1, P8): nothing to write.
      chargeTax: combo ? "" : String(product.chargeTax !== false),
      taxGroup: product.taxGroupId ? (groupLabel.get(String(product.taxGroupId)) ?? "") : "",
      trackStock: combo ? "" : String(product.trackStock !== false),
      hide_on_kiosk: String(product.hideOnKiosk === true),
      allowNegative: combo ? "" : String(product.allowNegative === true),
      trackBatches: combo ? "" : String(product.trackBatches === true),
      shelfLifeDays: numberCell(product.shelfLifeDays),
      expiryAlertDays: numberCell(product.expiryAlertDays),
      reorderLevel: numberCell(product.reorderLevel),
      description: product.description ?? "",
      notes: product.notes ?? "",
      amount: product.size ?? "",
      tags: joinList(product.tags),
      images: joinList(product.images),
      options: product.options?.length
        ? JSON.stringify(product.options.map(({ _id, name, values, position }) => ({ _id, name, position, values })))
        : "",
      variants: product.variants?.length
        ? JSON.stringify(
            product.variants.map((variant) => ({
              _id: String(variant._id),
              name: variant.name,
              sku: variant.sku,
              barcode: variant.barcode,
              barcodeFormat: variant.barcodeFormat,
              barcodeSource: variant.barcodeSource,
              price: variant.price,
              comparePrice: variant.comparePrice,
              ...(options.canViewCost && typeof variant.cost === "number" ? { cost: variant.cost } : {}),
              reorderLevel: variant.reorderLevel,
              optionValues: variant.optionValues,
            })),
          )
        : "",
      comboPriceMode: product.combo?.priceMode ?? "",
      comboPercentOff: product.combo?.priceMode === "percent_off" ? numberCell(product.combo.percentOff) : "",
      comboItems: product.combo ? comboItemsCell(product.combo) : "",
      stock: combo ? "" : numberCell(scopedStock ? (scopedStock.get(String(product._id)) ?? 0) : (product.stock ?? 0)),
    };
  });

  return {
    response: csvFileResponse(datedCsvFilename("products"), [
      csvLine([...EXPORT_COLUMNS, ...details.columns]),
      ...rows.map((row, index) => {
        const own = details.cellsOf(found[index]!._id);
        return csvLine([...EXPORT_COLUMNS.map((column) => row[column]), ...details.columns.map((column) => own[column] ?? "")]);
      }),
    ]),
    rowCount: rows.length,
  };
}

/** One part in the `comboItems` cell: by SKU, or by id when the part has none. */
type ComboItemCell = { sku: string; qty: number } | { id: string; variantId?: string; qty: number };

/**
 * Writes a combo's parts as the import reads them: each part's SKU (a
 * variant's own), or its id when it has no SKU. The parts are read in one
 * go, whether or not the export holds them.
 */
async function comboItemsWriter(found: readonly ProductRecord[]): Promise<(combo: ProductComboRecord) => string> {
  const partIds = [...new Set(found.flatMap((product) => product.combo?.items.map((item) => item.productId) ?? []))];
  const parts = new Map((partIds.length ? await loadProducts(partIds) : []).map((part) => [part._id, part]));
  return (combo) =>
    JSON.stringify(
      combo.items.map((item): ComboItemCell => {
        const part = parts.get(item.productId);
        const sku = item.variantId ? part?.variants.find((variant) => variant._id === item.variantId)?.sku : part?.sku;
        if (sku) return { sku, qty: item.qty };
        return { id: item.productId, ...(item.variantId ? { variantId: item.variantId } : {}), qty: item.qty };
      }),
    );
}

// ============================================
// Import
// ============================================

export type ProductImportResult = {
  created: number;
  updated: number;
  failed: number;
  /** `row` is the spreadsheet row; 0 = the file itself. */
  errors: { row: number; message: string }[];
  warnings: string[];
};

export type ProductImportContext = ProductServiceContext & {
  /** Set when the caller may not create products — rows that would create fail with it. */
  createRefusal?: string;
  /** Set when the caller may not edit products — rows that match one fail with it. */
  updateRefusal?: string;
};

function fileError(message: string, failed = 0): ProductImportResult {
  return { created: 0, updated: 0, failed, errors: [{ row: 0, message }], warnings: [] };
}

// --- Reading cells -------------------------------------------------------

type Cells = Record<string, string>;

function cellText(cells: Cells, column: string): string | undefined {
  const value = cells[column]?.trim();
  return value ? value : undefined;
}

function cellNumber(cells: Cells, column: string, example: string): number | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(value)) {
    throw new Error(
      `${column} must be a plain number such as ${example}, without currency symbols or thousands separators (got "${value}").`,
    );
  }
  return Number(value);
}

function cellWholeNumber(cells: Cells, column: string, example: string): number | undefined {
  const value = cellNumber(cells, column, example);
  if (value !== undefined && !Number.isInteger(value)) throw new Error(`${column} must be a whole number such as ${example} (got "${value}").`);
  return value;
}

function cellFlag(cells: Cells, column: string): boolean | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new Error(`${column} must be true or false (got "${value}").`);
}

function cellChoice<T extends string>(cells: Cells, column: string, choices: readonly T[]): T | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase().replace(/[\s-]+/g, "_");
  const match = choices.find((choice) => choice === normalized);
  if (!match) throw new Error(`${column} must be one of ${choices.join(", ")} (got "${value}").`);
  return match;
}

function cellTags(cells: Cells): string[] | undefined {
  const value = cellText(cells, "tags");
  if (value === undefined) return undefined;
  return [...new Set(value.split(/[|,]/).map((tag) => tag.trim()).filter(Boolean))];
}

/**
 * Image URLs are separated by `|`. A comma separates them only when every
 * piece is itself a URL: image CDNs put commas inside URLs (`w_400,h_400`),
 * and splitting one of those would import two broken images.
 */
function splitImageUrls(value: string): string[] {
  if (value.includes("|")) return value.split("|").map((url) => url.trim()).filter(Boolean);
  const pieces = value.split(",").map((url) => url.trim()).filter(Boolean);
  return pieces.length > 1 && pieces.every((url) => /^(https?:\/\/|\/(?!\/))/i.test(url)) ? pieces : [value];
}

function cellImages(cells: Cells): string[] | undefined {
  const value = cellText(cells, "images");
  if (value === undefined) return undefined;
  const urls = [...new Set(splitImageUrls(value))];
  // http(s) or a path on this site — never javascript:, data: or a bare file name.
  const invalid = urls.find((url) => !/^(https?:\/\/[^\s]+|\/(?!\/)[^\s]*)$/i.test(url));
  if (invalid) throw new Error(`images: "${invalid}" is not a link to an image. Use a public https:// URL.`);
  if (urls.length > MAX_PRODUCT_MEDIA) {
    throw new Error(`images: a product can have at most ${MAX_PRODUCT_MEDIA} images (got ${urls.length}).`);
  }
  return urls;
}

function cellJsonArray(cells: Cells, column: string): unknown[] | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${column} must be valid JSON.`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${column} must be a JSON array.`);
  return parsed;
}

function readRow(cells: Cells) {
  return {
    id: cellText(cells, "id"),
    name: cellText(cells, "name"),
    kind: cellChoice(cells, "kind", PRODUCT_KINDS),
    status: cellChoice(cells, "status", PRODUCT_STATUSES),
    sku: cellText(cells, "sku"),
    barcode: cellText(cells, "barcode"),
    barcodeFormat: cellChoice(cells, "barcodeFormat", BARCODE_FORMATS),
    barcodeSource: cellChoice(cells, "barcodeSource", BARCODE_SOURCES),
    category: cellText(cells, "category"),
    brand: cellText(cells, "brand"),
    unit: cellText(cells, "unit"),
    price: cellNumber(cells, "price", "24.99"),
    comparePrice: cellNumber(cells, "comparePrice", "29.99"),
    cost: cellNumber(cells, "cost", "12.50"),
    chargeTax: cellFlag(cells, "chargeTax"),
    taxGroup: cellText(cells, "taxGroup"),
    trackStock: cellFlag(cells, "trackStock"),
    hideOnKiosk: cellFlag(cells, "hide_on_kiosk"),
    allowNegative: cellFlag(cells, "allowNegative"),
    trackBatches: cellFlag(cells, "trackBatches"),
    shelfLifeDays: cellWholeNumber(cells, "shelfLifeDays", "365"),
    expiryAlertDays: cellWholeNumber(cells, "expiryAlertDays", "60"),
    reorderLevel: cellNumber(cells, "reorderLevel", "10"),
    description: cellText(cells, "description"),
    notes: cellText(cells, "notes"),
    size: cellText(cells, "amount"),
    tags: cellTags(cells),
    images: cellImages(cells),
    options: cellJsonArray(cells, "options"),
    variants: cellJsonArray(cells, "variants"),
    comboPriceMode: cellChoice(cells, "comboPriceMode", COMBO_PRICE_MODES),
    comboPercentOff: cellNumber(cells, "comboPercentOff", "15"),
    comboItems: cellJsonArray(cells, "comboItems"),
  };
}

type ProductRow = ReturnType<typeof readRow>;

// --- Stored products ------------------------------------------------------

type StoredProduct = Pick<ProductRecord, "_id" | "media" | "variants" | "name" | "kind" | "price" | "combo">;

function variantKey(optionValues: unknown) {
  if (!Array.isArray(optionValues)) return "";
  return optionValues
    .map((optionValue) =>
      optionValue && typeof optionValue === "object"
        ? `${String((optionValue as { optionName?: unknown }).optionName ?? "").trim().toLowerCase()}=${String((optionValue as { value?: unknown }).value ?? "").trim().toLowerCase()}`
        : String(optionValue).trim().toLowerCase(),
    )
    .sort()
    .join("|");
}

/**
 * Keep the identity of every variant a re-import describes again (same id,
 * or the same option values). Sales, stock levels and labels all point at a
 * variant's id; replacing the array wholesale would orphan them and hand every
 * variant a new barcode on each import.
 */
function carryVariantIdentity(next: Array<Record<string, unknown>>, existing: StoredProduct["variants"] | undefined) {
  if (!Array.isArray(existing) || existing.length === 0) return next;
  const byId = new Map(existing.map((variant) => [String(variant._id), variant]));
  const byKey = new Map(existing.map((variant) => [variantKey(variant.optionValues), variant]));
  return next.map((variant) => {
    const previous =
      (typeof variant._id === "string" ? byId.get(variant._id) : undefined) ?? byKey.get(variantKey(variant.optionValues));
    return previous ? { ...variant, _id: String(previous._id) } : { ...variant, _id: undefined };
  });
}

/**
 * The media list for an images column, or `null` when it would change nothing.
 * An image the file lists again keeps its entry; media the column cannot
 * describe (videos) stays after the images.
 */
function mergeImageMedia(existing: ProductMediaJson[] | undefined, urls: string[]): ProductMediaJson[] | null {
  const media = Array.isArray(existing) ? [...existing].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)) : [];
  const images = media.filter((item) => (item.type || "image") === "image");
  const others = media.filter((item) => (item.type || "image") !== "image");
  if (images.length === urls.length && images.every((item, index) => item.url === urls[index])) return null;
  const byUrl = new Map(images.map((item) => [item.url, item]));
  const next: ProductMediaJson[] = [
    ...urls.map((url) => byUrl.get(url) ?? ({ _id: crypto.randomUUID(), type: "image", url, position: 0 } as ProductMediaJson)),
    ...others,
  ];
  if (next.length > MAX_PRODUCT_MEDIA) {
    throw new Error(
      `images: this product also has ${others.length} videos, and a product can hold at most ${MAX_PRODUCT_MEDIA} media files in total.`,
    );
  }
  return next.map((item, position) => ({ ...item, position }));
}

function describeImportError(error: unknown): string {
  // The product's own rules (Mongoose's validators before): their messages name the field already.
  if (error instanceof RecordValidationError) return Object.values(error.errors).flat().join(" ");
  if (error instanceof ValidationError) {
    const messages = Object.entries(error.errors).flatMap(([field, list]) =>
      list.map((message) => (field === "_error" || field === "_root" ? message : `${field}: ${message}`)),
    );
    return messages.join(" ") || error.message;
  }
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Import failed.";
}

function zodIssues(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "row"}: ${issue.message}`).join(" ");
}

// --- One import run -------------------------------------------------------

type CategoryNode = { id: string; name: string; slug: string; parentId: string | null };

/**
 * What one file's rows share: the category tree, brands, units and tax groups
 * (loaded once — a thousand-row file names the same few dozen over and over).
 */
function createImportRun() {
  let categoryNodes: Promise<CategoryNode[]> | undefined;
  let lookups:
    | Promise<{
        brands: Array<{ id: string; name: string; slug: string }>;
        units: Array<{ id: string; name: string; symbol: string }>;
        groups: Array<{ id: string; name: string; code?: string }>;
      }>
    | undefined;

  function loadCategories() {
    // In the order they were made, as a message listing several names them.
    categoryNodes ??= db
      .select({ id: categories._id, name: categories.name, slug: categories.slug, parentId: categories.parentId })
      .from(categories)
      .orderBy(asc(categories._id))
      .then((rows) => rows.map((row) => ({ ...row, parentId: row.parentId ?? null })));
    return categoryNodes;
  }

  function loadLookups() {
    lookups ??= Promise.all([
      brandMatchKeys(),
      db.select({ _id: units._id, name: units.name, symbol: units.symbol }).from(units).orderBy(asc(units._id)),
      taxGroupLabels(),
    ]).then(([brandRows, unitRows, groups]) => ({
      brands: brandRows.map((row) => ({ id: row._id, name: row.name, slug: row.slug })),
      units: unitRows.map((row) => ({ id: row._id, name: row.name, symbol: row.symbol })),
      groups: groups.map((row) => ({ id: row._id, name: row.name, code: row.code })),
    }));
    return lookups;
  }

  function categoryPath(node: CategoryNode, nodes: CategoryNode[]) {
    const names = [node.name];
    let parentId = node.parentId;
    while (parentId && names.length < 5) {
      const parent = nodes.find((candidate) => candidate.id === parentId);
      if (!parent) break;
      names.unshift(parent.name);
      parentId = parent.parentId;
    }
    return names.join(" > ");
  }

  /**
   * A category by id, path ("Food > Snacks"), name or slug. A name several
   * branches share is refused rather than guessed.
   */
  async function resolveCategory(value: string): Promise<string> {
    const nodes = await loadCategories();
    if (/^[a-f0-9]{24}$/i.test(value) && nodes.some((node) => node.id === value)) return value;
    if (value.includes(">")) {
      let parentId: string | null = null;
      for (const part of value.split(">").map((name) => name.trim().toLowerCase())) {
        const match = nodes.find((node) => node.parentId === parentId && node.name.trim().toLowerCase() === part);
        if (!match) throw new Error(`Category "${value}" was not found. Check each level of the path.`);
        parentId = match.id;
      }
      if (parentId) return parentId;
    }
    const named = nodes.filter((node) => node.name.trim().toLowerCase() === value.toLowerCase());
    if (named.length === 1) return named[0]!.id;
    // Slugs are unique, so a value that is exactly one settles a shared name —
    // including a top-level category, which has no longer path to write.
    const exactSlug = nodes.find((node) => node.slug === value);
    if (exactSlug) return exactSlug.id;
    if (named.length > 1) {
      throw new Error(
        `Several categories are named "${value}": ${named
          .map((node) => `${categoryPath(node, nodes)} (slug: ${node.slug})`)
          .join(", ")}. Write the full path or the slug instead.`,
      );
    }
    const bySlug = nodes.find((node) => node.slug === value.toLowerCase() || node.slug === slugify(value));
    if (bySlug) return bySlug.id;
    throw new Error(`Category "${value}" was not found. Create it under Categories first, or use an existing category's name.`);
  }

  async function resolveBrand(value: string): Promise<string> {
    const { brands } = await loadLookups();
    const match =
      brands.find((brand) => brand.id === value) ??
      brands.find((brand) => brand.name.trim().toLowerCase() === value.toLowerCase()) ??
      brands.find((brand) => brand.slug === slugify(value));
    if (!match) throw new Error(`Brand "${value}" was not found. Create it under Brands first, or leave the brand empty.`);
    return match.id;
  }

  async function resolveUnit(value: string): Promise<string> {
    const { units } = await loadLookups();
    const lower = value.toLowerCase();
    const match =
      units.find((unit) => unit.id === value) ??
      units.find((unit) => unit.symbol.toLowerCase() === lower) ??
      units.find((unit) => unit.name.toLowerCase() === lower);
    if (!match) throw new Error(`Unit "${value}" was not found. Use a unit's symbol from Products → Units.`);
    return match.id;
  }

  async function resolveTaxGroup(value: string): Promise<string> {
    const { groups } = await loadLookups();
    const lower = value.toLowerCase();
    const match =
      groups.find((group) => group.id === value) ??
      groups.find((group) => group.code?.toLowerCase() === lower) ??
      groups.find((group) => group.name.toLowerCase() === lower);
    if (!match) throw new Error(`Tax group "${value}" was not found. Use a group's code or name from Settings → Tax.`);
    return match.id;
  }

  /** The product a row describes: by `id`, then `sku`, then `barcode`. */
  async function findExisting(row: ProductRow): Promise<StoredProduct | null> {
    if (row.id && /^[a-f0-9]{24}$/i.test(row.id)) {
      const byId = await loadProduct(row.id.toLowerCase());
      if (byId) return byId;
    }
    if (row.sku) {
      const code = normalizeLookupCode(row.sku);
      const bySku = await db
        .select({ _id: products._id })
        .from(products)
        .where(or(eq(products.skuNormalized, code), ilike(products.sku, escapeLike(row.sku))))
        .orderBy(asc(products._id))
        .limit(2);
      if (bySku.length > 1) {
        throw new Error(`SKU "${row.sku}" is used by more than one product. Add the id column from an export to say which one to update.`);
      }
      if (bySku[0]) return loadProduct(bySku[0]._id);
    }
    if (row.barcode) {
      const code = normalizeLookupCode(row.barcode);
      const [byBarcode] = await db
        .select({ _id: products._id })
        .from(products)
        .where(
          or(
            eq(products.barcodeNormalized, code),
            exists(
              db
                .select({ one: productVariants._id })
                .from(productVariants)
                .where(and(eq(productVariants.productId, products._id), eq(productVariants.barcodeNormalized, code))),
            ),
          ),
        )
        .orderBy(asc(products._id))
        .limit(1);
      if (byBarcode) return loadProduct(byBarcode._id);
    }
    return null;
  }

  /** One part a `comboItems` entry names, by SKU (a product's or a variant's) or by id. */
  async function resolveComboPart(entry: unknown, index: number): Promise<{ productId: string; variantId: string | null; qty: number }> {
    const where = `comboItems item ${index + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${where} must be an object such as {"sku":"RICE-5KG","qty":1}.`);
    const { sku, id, variantId, qty } = entry as Record<string, unknown>;
    if (typeof qty !== "number" || !Number.isFinite(qty) || qty <= 0) throw new Error(`${where}: qty must be a number above 0.`);
    if (typeof sku === "string" && sku.trim()) {
      const code = normalizeLookupCode(sku.trim());
      const [productRows, variantRows] = await Promise.all([
        db.select({ _id: products._id }).from(products).where(eq(products.skuNormalized, code)).orderBy(asc(products._id)).limit(2),
        db
          .select({ _id: productVariants._id, productId: productVariants.productId })
          .from(productVariants)
          .where(eq(productVariants.skuNormalized, code))
          .orderBy(asc(productVariants._id))
          .limit(2),
      ]);
      const matches = [
        ...productRows.map((row) => ({ productId: row._id, variantId: null })),
        ...variantRows.map((row) => ({ productId: row.productId, variantId: row._id })),
      ];
      if (matches.length > 1) {
        throw new Error(`${where}: SKU "${sku}" is used more than once. Give each product and variant its own SKU, or use the id from an export.`);
      }
      if (!matches[0]) throw new Error(`${where}: no product or variant has the SKU "${sku}". Import the part first, in an earlier row or file.`);
      return { ...matches[0], qty };
    }
    if (typeof id === "string" && /^[a-f0-9]{24}$/i.test(id)) {
      return { productId: id.toLowerCase(), variantId: typeof variantId === "string" && variantId ? variantId.toLowerCase() : null, qty };
    }
    throw new Error(`${where} needs the part's sku (or its id from an export).`);
  }

  /**
   * A combo row's settings and parts, or nothing to change. Blank cells keep
   * what the combo has; a row that says again what is stored sends nothing,
   * so re-importing an export never checks its price afresh (P5: a fixed
   * price the parts have since fallen below still sells, at their total).
   */
  async function comboOf(row: ProductRow, existing: StoredProduct | null): Promise<ProductComboRecord | undefined> {
    const filled = row.comboPriceMode !== undefined || row.comboPercentOff !== undefined || row.comboItems !== undefined;
    if ((row.kind ?? existing?.kind) !== "combo") {
      if (filled) throw new Error("comboPriceMode, comboPercentOff and comboItems are only for a combo: set kind to combo.");
      return undefined;
    }
    const stored = existing?.combo;
    if (!filled) {
      if (!existing) throw new Error('comboItems is required for a new combo, such as [{"sku":"RICE-5KG","qty":1}].');
      return undefined;
    }
    const priceMode = row.comboPriceMode ?? stored?.priceMode ?? (row.comboPercentOff !== undefined ? "percent_off" : "fixed");
    const percentOff = priceMode === "percent_off" ? (row.comboPercentOff ?? stored?.percentOff) : undefined;
    if (priceMode === "percent_off" && percentOff === undefined) {
      throw new Error("comboPercentOff is required when comboPriceMode is percent_off, such as 15.");
    }
    const items = row.comboItems ? await Promise.all(row.comboItems.map(resolveComboPart)) : (stored?.items ?? []);
    const combo: ProductComboRecord = { priceMode, ...(percentOff !== undefined ? { percentOff } : {}), items };
    const key = (record: ProductComboRecord) =>
      JSON.stringify([record.priceMode, record.percentOff ?? null, record.items.map((item) => [item.productId, item.variantId ?? null, item.qty])]);
    return stored && key(stored) === key(combo) ? undefined : combo;
  }

  /** The row as a product payload: only the cells it filled. */
  async function payloadOf(row: ProductRow, existing: StoredProduct | null): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {};
    const copy = [
      "name",
      "kind",
      "status",
      "sku",
      "barcode",
      "barcodeFormat",
      "barcodeSource",
      "price",
      "comparePrice",
      "cost",
      "chargeTax",
      "trackStock",
      "hideOnKiosk",
      "allowNegative",
      "trackBatches",
      "shelfLifeDays",
      "expiryAlertDays",
      "reorderLevel",
      "description",
      "notes",
      "size",
      "tags",
      "options",
    ] as const;
    for (const field of copy) if (row[field] !== undefined) payload[field] = row[field];
    if (row.barcode) {
      const inspection = inspectBarcode(row.barcode, { format: row.barcodeFormat, source: row.barcodeSource });
      if (!inspection.valid) throw new Error(`barcode: ${inspection.message || "invalid"}`);
    }
    if (row.category) payload.categoryId = await resolveCategory(row.category);
    if (row.brand) payload.brandId = await resolveBrand(row.brand);
    if (row.unit) payload.unitId = await resolveUnit(row.unit);
    if (row.taxGroup) payload.taxGroupId = await resolveTaxGroup(row.taxGroup);
    if (row.images) {
      const media = mergeImageMedia(existing?.media, row.images);
      if (media) payload.media = media;
    }
    if (row.variants) {
      payload.variants = carryVariantIdentity(row.variants as Array<Record<string, unknown>>, existing?.variants);
    }
    const combo = await comboOf(row, existing);
    if (combo) payload.combo = combo;
    // A percent-off combo's price is worked out from its parts; a fixed price
    // the row repeats is kept as it is, not checked against the parts again.
    if ((row.kind ?? existing?.kind) === "combo") {
      if ((combo ?? existing?.combo)?.priceMode === "percent_off" || (existing && !combo && row.price === existing.price)) delete payload.price;
    }
    return payload;
  }

  return { findExisting, payloadOf };
}

async function importProductRecords(
  records: Array<{ row: number; values: Cells }>,
  context: ProductImportContext,
  warnings: string[],
): Promise<ProductImportResult> {
  if (records.length === 0) return { ...fileError("The file has no product rows."), warnings };
  if (records.length > MAX_IMPORT_ROWS) {
    return fileError(`A file can hold at most ${MAX_IMPORT_ROWS} products; this one has ${records.length}. Split it into smaller files.`);
  }

  const run = createImportRun();
  const detailsOf = createDetailsReader();
  const deviceOf = createDeviceReader();
  const result: ProductImportResult = { created: 0, updated: 0, failed: 0, errors: [], warnings };

  for (const { row: rowNumber, values } of records) {
    try {
      const row = readRow(values);
      if (!row.name && !row.id && !row.sku && !row.barcode) throw new Error("The row has no name, id, sku or barcode.");
      const existing = await run.findExisting(row);
      const payload = await run.payloadOf(row, existing);
      // Posmic D-837: the row's medicine (a pharmacy's columns), read before anything is written so a bad cell fails the row.
      const medicine = await detailsOf(values, existing ? String(existing._id) : null);
      // Posmic D-835: an electronics shop's serials, warranty and specification columns.
      const device = await deviceOf(values);
      if (device) Object.assign(payload, device.product);
      if (existing) {
        if (context.updateRefusal) throw new Error(context.updateRefusal);
        const parsed = UpdateProductSchema.safeParse(payload);
        if (!parsed.success) throw new Error(zodIssues(parsed.error));
        await updateProduct(String(existing._id), parsed.data as ProductUpdateInput, context);
        if (medicine) {
          await saveRowMedicine(String(existing._id), medicine, context.audit).catch((error: unknown) => {
            throw new Error(`The product was updated, but not its medicine: ${describeImportError(error)}`);
          });
        }
        if (device?.spec) {
          await saveRowSpec(String(existing._id), device.spec).catch((error: unknown) => {
            throw new Error(`The product was updated, but not its specification: ${describeImportError(error)}`);
          });
        }
        result.updated += 1;
      } else {
        if (context.createRefusal) throw new Error(context.createRefusal);
        if (!row.name) throw new Error("name is required for a new product.");
        const pricedByParts = (payload.combo as ProductComboRecord | undefined)?.priceMode === "percent_off";
        if (row.price === undefined && !Array.isArray(payload.variants) && !pricedByParts) throw new Error("price is required for a new product.");
        const parsed = ProductInputSchema.safeParse({ price: 0, ...payload });
        if (!parsed.success) throw new Error(zodIssues(parsed.error));
        const created = await createProduct(parsed.data as ProductInput, context);
        result.created += 1;
        if (medicine) {
          await saveRowMedicine(String(created._id), medicine, context.audit).catch((error: unknown) => {
            throw new Error(`The product was created, but not its medicine: ${describeImportError(error)}`);
          });
        }
        if (device?.spec) {
          await saveRowSpec(String(created._id), device.spec).catch((error: unknown) => {
            throw new Error(`The product was created, but not its specification: ${describeImportError(error)}`);
          });
        }
      }
    } catch (error) {
      result.failed += 1;
      result.errors.push({ row: rowNumber, message: describeImportError(error) });
    }
  }
  return result;
}

export async function importProductsCsv(csvText: string, context: ProductImportContext): Promise<ProductImportResult> {
  const { headers, records } = parseCsv(csvText);
  if (headers.length === 0) return fileError("The file is empty.");

  const detailColumns = await importDetailColumns();
  const columns = headers.map((header) => COLUMN_BY_KEY.get(columnKey(header)) ?? (detailColumnOf(header, detailColumns) ?? undefined));
  if (!columns.some((column) => column && ROW_KEY_COLUMNS.has(column))) {
    return fileError(
      `The first row must hold the column names from the sample file (name, price, category, …). This file starts with: ${headers
        .slice(0, 4)
        .join(", ")}.`,
    );
  }

  const ignored = headers.filter((header, index) => header && !columns[index] && !EXPORT_ONLY_KEYS.has(columnKey(header)));
  const warnings = ignored.length ? [`These columns were not recognised and were ignored: ${ignored.join(", ")}.`] : [];

  return importProductRecords(
    records.map(({ row, values }) => {
      const cells: Cells = {};
      headers.forEach((header, index) => {
        const column = columns[index];
        const value = values[header] ?? "";
        // Two spellings of one column ("name" and "title"): a filled cell wins.
        if (column && (value || !(column in cells))) cells[column] = value;
      });
      return { row, values: cells };
    }),
    context,
    warnings,
  );
}

/**
 * One audit entry per import that changed the catalogue — who ran it, which
 * file, and what it did. A file whose every row was refused changed nothing.
 */
export async function auditProductImport(context: AuditContext, fileName: string, result: ProductImportResult) {
  if (result.created === 0 && result.updated === 0) return;
  await audit(context, {
    action: "IMPORT",
    resource: "product",
    changes: {
      summary: `Imported "${fileName}": ${result.created} created, ${result.updated} updated, ${result.failed} failed`,
    },
    metadata: { fileName, created: result.created, updated: result.updated, failed: result.failed },
  });
}

/** The export's audit row: the only trace a copy of the catalogue was taken. */
export async function auditProductExport(context: AuditContext, rowCount: number, filters: Record<string, unknown>) {
  await audit(context, {
    action: "EXPORT",
    resource: "product",
    changes: { summary: `Exported ${rowCount} products` },
    metadata: { rowCount, filters },
  });
}
