import "server-only";

import { and, asc, count, desc, eq, exists, gt, gte, inArray, lte, ne, not, or, sql, type SQL } from "drizzle-orm";
import { ApiError, ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import { medicinesOn } from "@/lib/pharmacy/medicine-access";
import { tenantHasFeature } from "@/lib/port-shims/features";
import { partListFacts } from "@/lib/products/product-profile-facts";
import { medicineMatches } from "@/lib/pharmacy/medicine-profiles";
import { specSearchConditions } from "@/lib/specs/spec-search"; // Posmic BT A shared (D-774)
import { partNumberSearchConditions } from "@/lib/auto-parts/numbers/part-number-search"; // Posmic BT HP2 (D-750)
import { giftCardsOn, GIFT_CARDS_OFF_MESSAGE } from "@/lib/gift-cards/gift-card-switch";
import { listResult, serializeRows, type ListResult } from "@/lib/api/list-query";
import type { AuditContext } from "@/lib/audit";
import { inspectBarcode, type BarcodeFormat, type BarcodeSource } from "@/lib/barcode/standards";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { expandCategoryIdsWithDescendants } from "@/lib/catalog/category-tree";
import { containsText, executorFor, foreignKeyViolation, RecordValidationError, startsWithText, storedId } from "@/lib/catalog/db-helpers";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { existingGroupIds } from "@/lib/customers/customer-group-pricing";
import { cleanGroupPrices, type GroupPrice } from "@/lib/customers/group-pricing";
import { newId } from "@/lib/ids";
import type { ProductOpeningRun } from "@/lib/inventory/product-opening-stock";
import { db } from "@/lib/pg/client";
import {
  brands,
  categories,
  locations,
  products,
  productVariants,
  stockCountLines,
  stockCounts,
  stockLevels,
  suppliers,
  taxGroups,
  transferItems,
  transfers,
  units,
  medicineProfiles,
  productSpecs,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { releaseProductBarcodeRegistry, assertProductBarcodesFree, syncProductBarcodeRegistry } from "@/lib/products/barcode-registry";
import { cleanBranchIds, cleanBranchPrices, type BranchPrice } from "@/lib/products/branch-catalog";
import {
  comboCanBeMade,
  comboDetailOf,
  comboListFacts,
  comboNames,
  comboQuantitiesOf,
  combosHolding,
  percentOffComboPrice,
  readComboPartFacts,
  type ComboDetail,
  type ComboListFacts,
} from "@/lib/products/combo-store";
import { comboItemKey, comboValidationErrors, type ComboInput } from "@/lib/products/combo-validation";
import { assertNoSerialParts, assertSerialProduct } from "@/lib/inventory/serials";
import { runProductAfterSave, type ProductSaveSide } from "@/lib/products/product-after-save";
import { stockWithin } from "@/lib/products/product-branch-stock";
import { kindFitsInCombo, type ProductKind, type ProductStatus } from "@/lib/products/product-kinds";
import { normalizeProductDocument } from "@/lib/products/product-normalize";
import { loadProduct, type ProductComboRecord, type ProductRecord, type ProductVariantRecord } from "@/lib/products/product-record";
import { PRODUCT_REFERENCES, type ProductReference } from "@/lib/products/product-references";
import type { ProductInput, ProductUpdateInput } from "@/lib/products/product-schema";
import { insertProductRows, updateProductRows, variantIdsTakenElsewhere } from "@/lib/products/product-store";
import { assertScaleCodeFits } from "@/lib/products/scale-code";
import {
  applyEntryDefaults,
  applyProductDefaults,
  assertProductDocument,
  castProductDocument,
} from "@/lib/products/product-validation";
import {
  extractClearedProductFields,
  sanitizeMedia,
  sanitizeOptions,
  sanitizeTags,
  sanitizeVariants,
} from "@/lib/products/sanitize";
import { productAllowsOversell, productTracksStock } from "@/lib/products/stock-policy";

/**
 * The product service: the only writer of `products` and its child tables
 * (the stock caches excepted — lib/products/product-stock-cache.ts is
 * theirs). The product routes, the quick edit and the import all write
 * through it.
 *
 * Every write runs in a transaction, together with the barcode registry it
 * reserves, so "a barcode exists once across products and variants" holds at
 * the database even for two saves racing. An update reads the product inside
 * the transaction (a REPEATABLE READ snapshot) and never writes the stock
 * caches: a sale landing in between makes the transaction retry, never lose
 * a count. A stock figure is never taken from a request.
 *
 * Cost is only returned to callers that may see it (`products.view_cost`).
 */

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** Fields a create or update may set. */
const WRITABLE_FIELDS = [
  "name",
  "kind",
  "status",
  "description",
  "notes",
  "size",
  "sku",
  "barcode",
  "barcodeFormat",
  "barcodeSource",
  "categoryId",
  "brandId",
  "unitId",
  "taxGroupId",
  "defaultSupplierId",
  "chargeTax",
  "loyaltyEarnPercent",
  "trackStock",
  "hideOnKiosk",
  // rst-t2
  "notForSale",
  "allergens",
  "dietary",
  "allergenNote",
  "prepInstructions",
  "allowNegative",
  "trackBatches",
  "shelfLifeDays",
  "expiryAlertDays",
  "trackSerials",
  "warrantyMonths",
  "installmentEligible",
  "reorderLevel",
  "price",
  "comparePrice",
  "cost",
  "availableAt",
  "branchPrices",
  "groupPrices",
  "options",
  "variants",
  "media",
  "tags",
  "externalIds",
  "combo",
  // CRM 2 P43: the item's number on a scale's label.
  "scaleCode",
] as const;

const REFERENCE_FIELDS = ["categoryId", "brandId", "unitId", "taxGroupId", "defaultSupplierId"] as const;

type Loose = Record<string, unknown>;

export interface ProductServiceContext {
  audit: AuditContext;
  /** `products.view_cost`: without it, cost never leaves the server. */
  canViewCost?: boolean;
  /**
   * `settings.loyalty`: without it a product's own loyalty % is left as it is
   * (points are value the business owes: who sets the rates sets this too).
   */
  canSetLoyalty?: boolean;
  /**
   * The `updatedAt` (ms) the change was made against (the editor's and the
   * quick edit's pin): when the product was saved since, nothing is written
   * and the answer is 412. A stock movement does not move `updatedAt`
   * (lib/products/product-stock-cache.ts), so a sale never turns an edit stale.
   */
  expectedVersion?: number;
  /**
   * Work that commits with a new product or not at all: its opening stock
   * (lib/inventory/product-opening-stock.ts), in the transaction runner that
   * work needs (the stock ledger's, which rides out contention).
   */
  alongside?: Pick<ProductOpeningRun, "transaction" | "write">;
}

/** The answer when a pinned change meets a product that moved since it was read. */
export function productChangedError(): ApiError {
  return new ApiError("This product changed since it was read. Reload it before changing it.", 412, "PRECONDITION_FAILED");
}

// ---------------------------------------------------------------------------
// Input → document
// ---------------------------------------------------------------------------

function trimmedOrNull(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : value);

/** `entry[key]` lower-cased where it is set. */
function lowerKeys(entry: unknown, keys: readonly string[]): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const out: Loose = { ...(entry as Loose) };
  for (const key of keys) if (typeof out[key] === "string") out[key] = lower(out[key]);
  return out;
}

/**
 * Ids as they are stored: lower case. MongoDB read an ObjectId sent in
 * either case as the one id; a `varchar` id and its foreign keys compare
 * case and all.
 */
function lowerIds(doc: Loose): void {
  for (const field of REFERENCE_FIELDS) if (typeof doc[field] === "string") doc[field] = lower(doc[field]);
  if (Array.isArray(doc.availableAt)) doc.availableAt = doc.availableAt.map(lower);
  if (Array.isArray(doc.branchPrices)) doc.branchPrices = doc.branchPrices.map((entry) => lowerKeys(entry, ["locationId", "variantId"]));
  if (Array.isArray(doc.groupPrices)) doc.groupPrices = doc.groupPrices.map((entry) => lowerKeys(entry, ["groupId", "variantId"]));
  if (Array.isArray(doc.variants)) doc.variants = doc.variants.map((entry) => lowerKeys(entry, ["_id"]));
}

/** A combo's settings as the product stores them (lib/products/product-record.ts): ids lower case, a percent only off a percent. */
function cleanCombo(raw: unknown): ProductComboRecord | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const input = raw as ComboInput;
  const percentOff = input.priceMode === "percent_off" && typeof input.percentOff === "number" ? input.percentOff : undefined;
  return {
    priceMode: input.priceMode === "percent_off" ? "percent_off" : "fixed",
    ...(percentOff !== undefined ? { percentOff } : {}),
    items: (Array.isArray(input.items) ? input.items : []).map((item) => ({
      productId: String(item.productId).toLowerCase(),
      variantId: item.variantId ? String(item.variantId).toLowerCase() : null,
      qty: Number(item.qty),
    })),
  };
}

/** The business's currency, which a combo's prices are worked out in. */
async function businessCurrency(): Promise<string> {
  return (await getSettingsLean()).general?.defaultCurrency || "USD";
}

/** The request's fields as the product stores them; only what was sent. */
function toWritable(input: Partial<ProductInput>): Loose {
  const doc: Loose = {};
  for (const field of WRITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    doc[field] = (input as Loose)[field];
  }
  // Variants stay raw here: an update merges each over its stored self first.
  if ("variants" in doc) doc.variants = structuredClone(doc.variants ?? []);
  lowerIds(doc);
  if ("options" in doc) doc.options = sanitizeOptions(doc.options);
  if ("media" in doc) doc.media = sanitizeMedia(doc.media);
  if ("tags" in doc) doc.tags = sanitizeTags(doc.tags);
  if ("availableAt" in doc) doc.availableAt = cleanBranchIds(doc.availableAt);
  if ("combo" in doc) doc.combo = cleanCombo(doc.combo);
  for (const field of ["description", "notes", "size"] as const) {
    if (field in doc) doc[field] = trimmedOrNull(doc[field]);
  }
  for (const field of REFERENCE_FIELDS) {
    if (field in doc && (doc[field] === "" || doc[field] === undefined)) doc[field] = null;
  }
  for (const field of ["sku", "barcode"] as const) {
    if (field in doc && typeof doc[field] === "string" && !(doc[field] as string).trim()) delete doc[field];
  }
  if ("externalIds" in doc) {
    const ids = doc.externalIds as Record<string, string> | undefined;
    doc.externalIds = ids ? Object.fromEntries(Object.entries(ids).filter(([, value]) => value)) : undefined;
  }
  return doc;
}

/** Every referenced record exists. */
async function assertReferences(doc: Loose): Promise<void> {
  const checks = [
    ["categoryId", categories, "That category no longer exists"],
    ["brandId", brands, "That brand no longer exists"],
    ["unitId", units, "That unit no longer exists"],
    ["taxGroupId", taxGroups, "That tax group no longer exists"],
    ["defaultSupplierId", suppliers, "That supplier no longer exists"],
  ] as const;
  const errors: Record<string, string[]> = {};
  for (const [field, table, message] of checks) {
    const value = doc[field];
    if (value === null || value === undefined) continue;
    const id = String(value);
    if (!OBJECT_ID.test(id)) {
      errors[field] = ["Choose a valid entry"];
      continue;
    }
    const [found] = await db.select({ _id: table._id }).from(table).where(eq(table._id, id)).limit(1);
    if (!found) errors[field] = [message];
  }
  // The branches it is sold at and priced at.
  const soldAt = cleanBranchIds(doc.availableAt);
  const pricedAt = cleanBranchIds(Array.isArray(doc.branchPrices) ? (doc.branchPrices as Loose[]).map((entry) => entry?.locationId) : []);
  const named = [...new Set([...soldAt, ...pricedAt])];
  if (named.length > 0) {
    const rows = await db.select({ _id: locations._id }).from(locations).where(inArray(locations._id, named));
    const known = new Set(rows.map((row) => row._id));
    if (soldAt.some((id) => !known.has(id))) errors.availableAt = ["That branch no longer exists"];
    if (pricedAt.some((id) => !known.has(id))) errors.branchPrices = ["That branch no longer exists"];
  }
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
}

/**
 * The branch prices a save keeps (lib/products/branch-catalog.ts): one per
 * branch and variant, and none for a variant the product no longer has.
 */
function keptBranchPrices(raw: unknown, variants: Loose[]): BranchPrice[] {
  const { entries, duplicate } = cleanBranchPrices(raw, variants.map((variant) => String(variant._id)));
  if (duplicate) throw new ValidationError({ branchPrices: ["A branch takes one price per variant"] });
  return entries;
}

/**
 * The customer group prices a save keeps (lib/customers/group-pricing.ts): one
 * per group and variant, none for a variant the product no longer has, none
 * for a group that was deleted.
 */
async function keptGroupPrices(raw: unknown, variants: Loose[]): Promise<GroupPrice[]> {
  const groups = await existingGroupIds(Array.isArray(raw) ? (raw as Loose[]).map((entry) => entry?.groupId) : []);
  const { entries, duplicate } = cleanGroupPrices(raw, variants.map((variant) => String(variant._id)), groups);
  if (duplicate) throw new ValidationError({ groupPrices: ["A customer group takes one price per variant"] });
  return entries;
}

/** Every barcode on the product is well-formed for its format (main-app's check). */
function assertBarcodesValid(doc: Loose & { variants?: Loose[] }): void {
  const invalid: string[] = [];
  for (const candidate of [doc, ...(Array.isArray(doc.variants) ? doc.variants : [])]) {
    if (typeof candidate.barcode !== "string" || !candidate.barcode.trim()) continue;
    const inspection = inspectBarcode(candidate.barcode, {
      format: typeof candidate.barcodeFormat === "string" ? (candidate.barcodeFormat as BarcodeFormat) : undefined,
      source: typeof candidate.barcodeSource === "string" ? (candidate.barcodeSource as BarcodeSource) : undefined,
    });
    if (!inspection.valid) invalid.push(`${candidate.barcode}: ${inspection.message || "invalid"}`);
  }
  if (invalid.length > 0) throw new ValidationError({ barcode: invalid });
}

function duplicateBarcodeMessage(duplicates: string[]): string {
  return `Duplicate barcode value: ${duplicates.join(", ")}`;
}

function assertNoDuplicates(duplicates: string[]): void {
  if (duplicates.length > 0) throw new ValidationError({ barcode: [duplicateBarcodeMessage(duplicates)] });
}

/**
 * Two variants with one id would share a stock cache: every movement of one
 * would move the other.
 */
function assertDistinctVariantIds(variants: readonly Loose[]): void {
  const seen = new Set<string>();
  variants.forEach((variant, index) => {
    const id = String(variant._id);
    if (seen.has(id)) throw new ValidationError({ [`variants.${index}`]: ["Two variants share one id"] });
    seen.add(id);
  });
}

/**
 * A variant id is the catalogue's, not only its product's: one another
 * product already uses (a CSV row copied from that product's export, say) is
 * a new variant here and gets a new id, and the branch and group prices that
 * named it follow.
 */
async function freshenTakenVariantIds(executor: Tx | typeof db, productId: string | null, doc: Loose & { variants?: Loose[] }, own: ReadonlySet<string>): Promise<void> {
  const variants = doc.variants ?? [];
  const candidates = variants.map((variant) => String(variant._id)).filter((id) => !own.has(id));
  const taken = await variantIdsTakenElsewhere(executor, productId, candidates);
  if (taken.size === 0) return;
  const renamed = new Map<string, string>();
  for (const variant of variants) {
    const id = String(variant._id);
    if (!taken.has(id)) continue;
    const next = renamed.get(id) ?? newId();
    renamed.set(id, next);
    variant._id = next;
  }
  for (const key of ["branchPrices", "groupPrices"] as const) {
    if (!Array.isArray(doc[key])) continue;
    doc[key] = (doc[key] as unknown[]).map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const variantId = (entry as Loose).variantId;
      return typeof variantId === "string" && renamed.has(variantId) ? { ...(entry as Loose), variantId: renamed.get(variantId) } : entry;
    });
  }
}

/**
 * The transaction handle of the run that commits with a new product (its
 * opening stock), as this service writes with it.
 */
function postgresTransactionOf(handle: unknown): Tx {
  const candidate = handle as Partial<Tx> | null | undefined;
  if (candidate && typeof candidate.insert === "function" && typeof candidate.select === "function") return handle as Tx;
  throw new ServiceUnavailableError("Opening stock cannot be given with a new product right now. Create the product first, then give its opening stock.");
}

// ---------------------------------------------------------------------------
// Combos (docs/COMBO_PLAN.md)
// ---------------------------------------------------------------------------

/**
 * Checks a combo against its parts as they stand in the transaction
 * (lib/products/combo-validation.ts) and, for a percent-off combo, works out
 * its price from them. `checkPrice`: the save sets the price or the parts, so
 * a fixed price must not be above the parts' total (P5); an edit of anything
 * else leaves that to the sale, which caps it.
 */
async function prepareCombo(
  tx: Tx,
  doc: Loose,
  options: { comboId: string; checkPrice: boolean; heldBefore?: ReadonlySet<string>; currency: string },
): Promise<void> {
  const combo = doc.combo as ProductComboRecord | undefined;
  if (!combo) throw new ValidationError({ "combo.items": ["Add the items the combo holds"] });
  await assertNoSerialParts(tx, combo.items);
  const parts = await readComboPartFacts(combo.items, tx);
  const errors = comboValidationErrors({
    comboId: options.comboId,
    price: Number(doc.price) || 0,
    combo,
    parts,
    currency: options.currency,
    checkPrice: options.checkPrice,
    heldBefore: options.heldBefore,
  });
  if (errors.length > 0) {
    const byPath: Record<string, string[]> = {};
    for (const [path, message] of errors) byPath[path] ??= [message];
    throw new RecordValidationError(byPath);
  }
  if (combo.priceMode === "percent_off") doc.price = await percentOffComboPrice(combo, options.currency, tx);
}

/** A product a combo holds, refused something that would break the combo (P11). */
function inComboError(message: string, holders: Awaited<ReturnType<typeof combosHolding>>): ConflictError {
  return new ConflictError(`${message} ${holders.length === 1 ? "the combo" : "the combos"} ${comboNames(holders)}`.trim(), { reason: "IN_COMBO" });
}

/**
 * What an edit may not do to a product a combo holds (P11): drop a variant a
 * combo holds, give variants to a product a combo holds without one (the
 * combo would then name no variant of a variant product), move it to a unit
 * that cannot express what a combo holds of it (0.5 kg as pieces), or make
 * it a kind no combo may hold. Archiving it is allowed: it stops the combo
 * selling, and the product list says so.
 */
async function assertComboPartsKept(existing: ProductRecord, merged: Loose & { variants: Loose[] }, tx: Tx): Promise<void> {
  if (!kindFitsInCombo(existing.kind)) return;
  const holders = await combosHolding(existing._id, tx);
  if (holders.length === 0) return;
  if (merged.kind !== existing.kind && !kindFitsInCombo(merged.kind)) {
    throw inComboError("This product cannot change to that kind while it is in", holders);
  }
  const kept = new Set(merged.variants.map((variant) => String(variant._id)));
  for (const variant of existing.variants) {
    if (kept.has(variant._id)) continue;
    const holding = await combosHolding(existing._id, tx, variant._id);
    if (holding.length > 0) throw inComboError(`Variant "${variant.name}" cannot be removed: take it out of`, holding);
  }
  if (existing.variants.length === 0 && merged.variants.length > 0) {
    throw inComboError("This product cannot take variants: take it out of", holders);
  }
  const nextUnitId = merged.unitId ? String(merged.unitId) : null;
  if (nextUnitId !== (existing.unitId ?? null)) {
    const [unit] = nextUnitId ? await tx.select({ decimals: units.decimals }).from(units).where(eq(units._id, nextUnitId)).limit(1) : [];
    const decimals = unit?.decimals ?? 0;
    const held = await comboQuantitiesOf(existing._id, tx);
    if (held.some((entry) => !isValidQuantity(entry.qty, decimals))) {
      throw inComboError("The new unit cannot express what is held of this product in", holders);
    }
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function createProduct(input: ProductInput, ctx: ProductServiceContext): Promise<ProductDetail> {
  const doc = toWritable(input);
  extractClearedProductFields(doc);
  if ("variants" in doc) doc.variants = sanitizeVariants(doc.variants);
  if (!ctx.canSetLoyalty) delete doc.loyaltyEarnPercent;
  if (!ctx.canViewCost) {
    delete doc.cost;
    for (const variant of Array.isArray(doc.variants) ? (doc.variants as Loose[]) : []) delete variant.cost;
  }
  // 2026-10-27: no new gift card product while gift cards are switched off (a file import row included).
  if (doc.kind === "gift_card" && !(await giftCardsOn())) throw new ValidationError({ kind: [GIFT_CARDS_OFF_MESSAGE] });
  const currency = doc.kind === "combo" ? await businessCurrency() : "USD";
  await assertReferences(doc);
  const productId = newId();
  const variants = Array.isArray(doc.variants) ? (doc.variants as Loose[]) : [];
  for (const variant of variants) if (!variant._id) variant._id = newId();
  assertDistinctVariantIds(variants);
  await freshenTakenVariantIds(db, null, doc, new Set());
  if ("branchPrices" in doc) doc.branchPrices = keptBranchPrices(doc.branchPrices, variants);
  if ("groupPrices" in doc) doc.groupPrices = await keptGroupPrices(doc.groupPrices, variants);

  // The document is built afresh on every run of the transaction: a run that
  // lost a race starts over (new barcodes included), as `new Product(…)` did.
  const write = async (tx: Tx, alongside?: () => Promise<void>): Promise<ProductSaveSide> => {
    const plain = structuredClone(doc) as Loose & { variants?: Loose[] };
    applyProductDefaults(plain);
    castProductDocument(plain);
    if (plain.kind === "combo") await prepareCombo(tx, plain, { comboId: productId, checkPrice: true, currency });
    const { duplicateBarcodes } = normalizeProductDocument(plain);
    castProductDocument(plain);
    assertProductDocument(plain, duplicateBarcodes.length > 0 ? [["barcode", duplicateBarcodeMessage(duplicateBarcodes)]] : []);
    await assertSerialProduct(tx, productId, plain);
    assertBarcodesValid(plain);
    await assertProductBarcodesFree(productId, plain, tx);
    await assertScaleCodeFits(tx, productId, plain);
    try {
      await insertProductRows(tx, productId, plain, new Date());
    } catch (error) {
      throw writeRefusal(error) ?? error;
    }
    await syncProductBarcodeRegistry(productId, plain, tx);
    await alongside?.();
    return { ...plain, _id: productId, stock: 0 };
  };
  const run = ctx.alongside;
  const saved = run
    ? await run.transaction("product.create", (handle) => write(postgresTransactionOf(handle), () => run.write(handle, productId)))
    : await withTransaction("product.create", (tx) => write(tx));

  await runProductAfterSave({ productId, before: null, after: saved, audit: ctx.audit });
  return getProductDetail(productId, ctx);
}

/**
 * Applies the fields sent (and only those) to the stored product, re-derives
 * the computed fields from the merged result, and writes both with the
 * registry in one transaction.
 */
export async function updateProduct(
  id: string,
  input: ProductUpdateInput,
  ctx: ProductServiceContext,
): Promise<ProductDetail> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Product");
  const productId = storedId(id);
  const patch = toWritable(input);
  const cleared = extractClearedProductFields(patch);
  // Nobody changes a cost they may not see.
  if (!ctx.canViewCost) {
    delete patch.cost;
    delete cleared.cost;
  }
  // Nor a loyalty % without the right to set the rates: it stays as stored.
  if (!ctx.canSetLoyalty) {
    delete patch.loyaltyEarnPercent;
    delete cleared.loyaltyEarnPercent;
  }
  await assertReferences(patch);

  const { before, after } = await withTransaction("product.update", async (tx) => {
    const existing = await loadProduct(productId, tx);
    if (!existing) throw new NotFoundError("Product");
    if (ctx.expectedVersion !== undefined && existing.updatedAt.getTime() !== ctx.expectedVersion) {
      throw productChangedError();
    }
    // A combo stays a combo, and nothing else becomes one: its parts and its
    // sales are kept apart from any other kind's.
    if (typeof patch.kind === "string" && (patch.kind === "combo") !== (existing.kind === "combo")) {
      throw new ValidationError({ kind: ["A product cannot become a combo, or stop being one: create a new product instead"] });
    }

    const merged: Loose & { variants?: Loose[] } = serializeForMerge(existing);
    const storedVariants = merged.variants ?? [];
    Object.assign(merged, structuredClone(patch));
    for (const field of Object.keys(cleared)) delete merged[field];

    // A variant sent is merged over its stored self (by id): fields it leaves
    // out keep their value (its barcode, SKU, options), `null` clears one.
    if (Array.isArray(patch.variants)) {
      const storedPlainById = new Map(storedVariants.map((variant) => [String(variant._id), variant]));
      merged.variants = sanitizeVariants(
        (patch.variants as Loose[]).map((incoming) => {
          const stored = incoming._id ? storedPlainById.get(String(incoming._id)) : undefined;
          if (!stored) return incoming;
          const next: Loose = { ...stored, ...incoming };
          // A new picture choice re-derives the picture.
          if ("mediaId" in incoming && incoming.mediaId !== stored.mediaId && !("image" in incoming)) delete next.image;
          return next;
        }),
      );
    }

    // Each variant keeps its stock cache (an edit never writes it; a new one
    // starts at 0). Without cost rights, each keeps its stored cost too.
    const storedById = new Map(existing.variants.map((variant) => [variant._id, variant]));
    merged.variants = (Array.isArray(merged.variants) ? merged.variants : []).map((variant) => {
      const variantId = variant._id ? String(variant._id) : newId();
      const stored = storedById.get(variantId);
      const next: Loose = { ...variant, _id: variantId, stock: stored?.stock ?? 0 };
      if (!ctx.canViewCost) {
        if (typeof stored?.cost === "number") next.cost = stored.cost;
        else delete next.cost;
      }
      return next;
    });
    assertDistinctVariantIds(merged.variants);
    await freshenTakenVariantIds(tx, productId, merged, new Set(storedById.keys()));
    // A removed variant takes its branch prices with it.
    if (Array.isArray(merged.branchPrices)) merged.branchPrices = keptBranchPrices(merged.branchPrices, merged.variants);
    // And its customer group prices, as does a deleted group.
    if (Array.isArray(merged.groupPrices)) merged.groupPrices = await keptGroupPrices(merged.groupPrices, merged.variants);

    await assertVariantChangesKeepHistory(existing, merged.variants, tx);
    await assertComboPartsKept(existing, merged as Loose & { variants: Loose[] }, tx);
    if (merged.kind === "combo") {
      await prepareCombo(tx, merged, {
        comboId: productId,
        checkPrice: "price" in patch || "combo" in patch,
        heldBefore: new Set((existing.combo?.items ?? []).map(comboItemKey)),
        currency: await businessCurrency(),
      });
    }

    const { duplicateBarcodes } = normalizeProductDocument(merged);
    assertNoDuplicates(duplicateBarcodes);
    assertBarcodesValid(merged);
    await assertStockStaysCounted(productId, existing, merged, tx);

    applyEntryDefaults(merged);
    castProductDocument(merged);
    await assertProductBarcodesFree(productId, merged, tx);
    await assertScaleCodeFits(tx, productId, merged);
    // What Mongoose's update validators checked over the fields an update sets.
    assertProductDocument(merged);
    await assertSerialProduct(tx, productId, merged, existing);

    const kept = new Set(merged.variants.map((variant) => String(variant._id)));
    const removed = existing.variants.filter((variant) => !kept.has(variant._id));
    try {
      const written = await updateProductRows(tx, productId, merged, removed.map((variant) => variant._id), new Date());
      if (!written) throw new NotFoundError("Product");
    } catch (error) {
      throw writeRefusal(error, removed) ?? error;
    }
    await syncProductBarcodeRegistry(productId, merged, tx);
    const updated = await loadProduct(productId, tx);
    if (!updated) throw new NotFoundError("Product");
    return { before: existing as unknown as ProductSaveSide, after: updated as unknown as ProductSaveSide };
  });

  await runProductAfterSave({ productId, before, after, audit: ctx.audit });
  return getProductDetail(productId, ctx);
}

/**
 * What an edit may not do to stock and history: drop a variant that has stock
 * on hand or that a sale, purchase or movement names (it is kept; the business
 * sets its stock to zero first), or give variants to a product whose own,
 * unvariated stock is on hand (that stock would belong to no variant) or
 * whose history names no variant — the ledger refuses a line without a
 * variant on a variant product, so returning, voiding or receiving one of
 * those old lines would fail for good.
 */
async function assertVariantChangesKeepHistory(existing: ProductRecord, nextVariants: Loose[], tx: Tx): Promise<void> {
  const stored = existing.variants;
  if (stored.length === 0 && nextVariants.length > 0) {
    if ((existing.stock ?? 0) !== 0) {
      throw new ConflictError("This product has stock on hand without variants; bring it to zero before adding variants");
    }
    const reference = await findProductReference(existing._id, tx);
    if (reference) {
      throw new ConflictError(
        `This product has ${reference.label} recorded without variants; create the variants as a new product and archive this one`,
        { reason: "HISTORY" },
      );
    }
  }
  const kept = new Set(nextVariants.map((variant) => String(variant._id)));
  for (const variant of stored) {
    if (kept.has(variant._id)) continue;
    if ((variant.stock ?? 0) !== 0) {
      throw new ConflictError(`Variant "${variant.name}" has stock on hand and cannot be removed`);
    }
    for (const reference of PRODUCT_REFERENCES) {
      if (!reference.variantField) continue;
      if (await isReferenced(reference, existing._id, variant._id, tx)) {
        throw new ConflictError(`Variant "${variant.name}" has ${reference.label} and cannot be removed`);
      }
    }
  }
}

/** The table a product's or a variant's foreign key belongs to, from its name (`sale_lines_product_id_fkey`). */
function referencingTable(constraint: string): string {
  return constraint.replace(/_(product|variant)_id_fkey$/, "");
}

/** What records a foreign key names, for a refusal: the reference's label, else its table in words. */
function referenceLabel(constraint: string): string {
  const table = referencingTable(constraint);
  return PRODUCT_REFERENCES.find((reference) => reference.collection === table)?.label ?? table.replace(/_/g, " ");
}

/**
 * A record the save names, removed while the save was on its way: the answer
 * `assertReferences` gives when it finds it gone first.
 */
const REFERENCE_KEYS: Record<string, [string, string]> = {
  products_category_id_categories_id_fkey: ["categoryId", "That category no longer exists"],
  products_brand_id_brands_id_fkey: ["brandId", "That brand no longer exists"],
  products_unit_id_units_id_fkey: ["unitId", "That unit no longer exists"],
  products_tax_group_id_tax_groups_id_fkey: ["taxGroupId", "That tax group no longer exists"],
  products_default_supplier_id_fkey: ["defaultSupplierId", "That supplier no longer exists"],
  product_available_at_location_id_locations_id_fkey: ["availableAt", "That branch no longer exists"],
  product_branch_prices_location_id_locations_id_fkey: ["branchPrices", "That branch no longer exists"],
  product_group_prices_group_id_fkey: ["groupPrices", "That customer group no longer exists"],
};

/**
 * A product write the foreign keys refused, by the key: a referenced record
 * removed in the same instant, or — `removed` — a variant that history named
 * after all (a line written between the check and the delete), with the
 * answer the check gives.
 */
function writeRefusal(error: unknown, removed: readonly ProductVariantRecord[] = []): ApiError | null {
  const key = foreignKeyViolation(error);
  if (key === null) return null;
  const reference = REFERENCE_KEYS[key];
  if (reference) return new ValidationError({ [reference[0]]: [reference[1]] });
  if (key.endsWith("_variant_id_fkey") && removed.length > 0) {
    const name = removed.length === 1 ? removed[0]!.name : removed.map((variant) => variant.name).join(", ");
    return new ConflictError(`Variant "${name}" has ${referenceLabel(key)} and cannot be removed`);
  }
  return null;
}

/**
 * What an edit may not do to stock the branches hold or have shipped:
 *
 * - stop tracking it (a service, a gift card, Track stock off) or archive the
 *   product — either leaves the units where nothing can sell, count or adjust
 *   them, and an archived product drops off the inventory screens while the
 *   valuation still counts it. The units come to zero first, and a transfer
 *   in transit is received or cancelled first.
 * - move the product to a unit that cannot express what a branch holds
 *   (2.5 kg as pieces), which no movement could then take away; or, once the
 *   product has history, to a unit with fewer decimals: its sales and
 *   receipts were counted in the old unit, and returning 2.5 kg sold before
 *   the change would be refused by the ledger.
 *
 * Stock is read from `stock_levels`, the ledger's truth, never the cache.
 */
async function assertStockStaysCounted(id: string, existing: ProductRecord, merged: Loose, tx: Tx): Promise<void> {
  if (!productTracksStock(existing)) return;
  const stopsTracking = !productTracksStock(merged as Parameters<typeof productTracksStock>[0]);
  const archives = merged.status === "archived" && existing.status !== "archived";
  const nextUnitId = merged.unitId ? String(merged.unitId) : null;
  const previousUnitId = existing.unitId ?? null;
  const unitChanges = nextUnitId !== previousUnitId;
  if (!stopsTracking && !archives && !unitChanges) return;

  const levels = await tx
    .select({ onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(and(eq(stockLevels.productId, id), ne(stockLevels.onHand, 0)));
  if (stopsTracking || archives) {
    const outcome = stopsTracking ? "it stops tracking stock" : "it is archived";
    if (levels.length > 0) {
      throw new ConflictError(`This product has stock on hand; bring it to zero with an adjustment or a stock count before ${outcome}`, {
        reason: "STOCK_ON_HAND",
      });
    }
    if (await hasStockInTransit(id, tx)) {
      throw new ConflictError(`This product is on a transfer in transit; receive or cancel the transfer before ${outcome}`, {
        reason: "STOCK_IN_TRANSIT",
      });
    }
    const open = stopsTracking ? await openStockDocument(id, tx) : null;
    if (open) {
      throw new ConflictError(`This product is on ${open}, which is still open; finish or cancel it, or take the product off it, before ${outcome}`, {
        reason: "OPEN_STOCK_DOCUMENT",
      });
    }
  }
  if (!unitChanges) return;

  const decimalsOf = async (unitId: string | null) => {
    if (!unitId) return 0;
    const [unit] = await tx.select({ decimals: units.decimals }).from(units).where(eq(units._id, unitId)).limit(1);
    return unit?.decimals ?? 0;
  };
  const decimals = await decimalsOf(nextUnitId);
  if (levels.some((level) => !isValidQuantity(Math.abs(level.onHand), decimals))) {
    throw new ConflictError("A branch holds a quantity of this product the new unit cannot express; bring it to a whole amount in that unit first");
  }
  if (decimals < (await decimalsOf(previousUnitId))) {
    const reference = await findProductReference(id, tx);
    if (reference) {
      throw new ConflictError(
        `This product has ${reference.label} counted in a unit with more decimals; a return of one of them could not be counted in the new unit. Keep the unit, or create a new product for it`,
        { reason: "HISTORY" },
      );
    }
  }
}

/** Whether a record of this kind names the product (or, given one, that variant of it). */
async function isReferenced(reference: ProductReference, productId: string, variantId: string | null, tx?: Tx | null): Promise<boolean> {
  const variant =
    variantId && reference.variantField ? sql` and ${sql.identifier(reference.variantField)} = ${variantId}` : sql``;
  const result = await executorFor(tx).execute<{ found: number }>(
    sql`select 1 as found from ${sql.identifier(reference.collection)} where ${sql.identifier(reference.field)} = ${productId}${variant} limit 1`,
  );
  return result.rows.length > 0;
}

/** The first kind of record that names this product (PRODUCT_REFERENCES), or null: no history. */
async function findProductReference(id: string, tx?: Tx | null): Promise<ProductReference | null> {
  for (const reference of PRODUCT_REFERENCES) {
    if (await isReferenced(reference, id, null, tx)) return reference;
  }
  return null;
}

/**
 * Whether a shipped transfer carries this product: units that left one
 * branch's stock level and are not at the other's yet, so an on-hand check
 * alone does not see them (lib/inventory/transfers.ts).
 */
async function hasStockInTransit(id: string, tx: Tx): Promise<boolean> {
  const [hit] = await tx
    .select({ _id: transfers._id })
    .from(transfers)
    .innerJoin(transferItems, eq(transferItems.transferId, transfers._id))
    .where(and(eq(transfers.status, "in_transit"), eq(transferItems.productId, id)))
    .limit(1);
  return Boolean(hit);
}

/**
 * A stock document still open on this product that could not be finished
 * once the product holds no stock (inventory audit G4): a count being counted
 * or waiting for approval — its approval checks every line against the
 * catalogue and would refuse the whole count — or a transfer not yet
 * shipped, whose line the ledger would skip on shipping and whose units
 * rejected on arrival could then never be written off. Named for the
 * message, or null.
 */
async function openStockDocument(id: string, tx: Tx): Promise<string | null> {
  const [count] = await tx
    .select({ number: stockCounts.number })
    .from(stockCounts)
    .innerJoin(stockCountLines, eq(stockCountLines.stockCountId, stockCounts._id))
    .where(and(inArray(stockCounts.status, ["counting", "submitted"]), eq(stockCountLines.productId, id)))
    .limit(1);
  if (count) return `stock count ${count.number}`;
  const [transfer] = await tx
    .select({ number: transfers.number })
    .from(transfers)
    .innerJoin(transferItems, eq(transferItems.transferId, transfers._id))
    .where(and(inArray(transfers.status, ["draft", "ready_to_ship"]), eq(transferItems.productId, id)))
    .limit(1);
  return transfer ? `transfer ${transfer.number}` : null;
}

/** A product read back as plain data a patch can be merged into (ids as strings). */
function serializeForMerge(product: ProductRecord): Loose & { variants?: Loose[] } {
  const plain = serializeRows<Loose & { variants?: Loose[] }>(product);
  delete plain._id;
  delete plain.createdAt;
  delete plain.updatedAt;
  return plain;
}

const STOCK_ON_HAND =
  "This product has stock on hand; bring it to zero with an adjustment or a stock count before it is deleted or archived";

/**
 * Deletes a product nothing points at. One with stock on hand (refused with
 * `reason: "STOCK_ON_HAND"`: it comes to zero first), or one that other
 * records reference (PRODUCT_REFERENCES: stock movements, sales, purchases;
 * `reason: "HISTORY"`), is refused; the business archives it instead.
 *
 * The checks read inside the delete's transaction, so they and the delete
 * see one snapshot. A stock movement landing meanwhile writes the product's
 * stock cache, which conflicts with the delete: one of the two retries and
 * sees the other. A line of any kind naming the product, committed in the
 * same instant, is refused by its foreign key, so the delete fails with the
 * same answer.
 */
export async function deleteProduct(id: string, ctx: ProductServiceContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Product");
  const productId = storedId(id);
  const existing = await withTransaction("product.delete", async (tx) => {
    const product = await loadProduct(productId, tx);
    if (!product) throw new NotFoundError("Product");
    const cached = (product.stock ?? 0) !== 0 || product.variants.some((variant) => (variant.stock ?? 0) !== 0);
    const [level] = cached
      ? [true]
      : await tx
          .select({ _id: stockLevels._id })
          .from(stockLevels)
          .where(and(eq(stockLevels.productId, productId), ne(stockLevels.onHand, 0)))
          .limit(1);
    if (level) throw new ConflictError(STOCK_ON_HAND, { reason: "STOCK_ON_HAND" });
    // P11: a part of a combo leaves the combo first; archiving it instead stops the combo selling.
    const holders = await combosHolding(productId, tx);
    if (holders.length > 0) throw inComboError("This product cannot be deleted: take it out of", holders);
    await assertProductUnreferenced(productId, tx);
    await releaseProductBarcodeRegistry(productId, tx);
    try {
      await tx.delete(products).where(eq(products._id, productId));
    } catch (error) {
      const key = foreignKeyViolation(error);
      if (key?.startsWith("product_combo_items_")) throw inComboError("This product cannot be deleted: take it out of", await combosHolding(productId));
      if (key !== null) throw new ConflictError(`This product has ${referenceLabel(key)}; archive it instead`, { reason: "HISTORY" });
      throw error;
    }
    return product;
  });
  await runProductAfterSave({ productId, before: existing as unknown as ProductSaveSide, after: null, audit: ctx.audit });
}

export async function assertProductUnreferenced(id: string, tx?: Tx | null): Promise<void> {
  const reference = await findProductReference(storedId(id), tx);
  if (reference) throw new ConflictError(`This product has ${reference.label}; archive it instead`, { reason: "HISTORY" });
}

/** A product the bulk status change left where it was, and why. */
export interface ProductStatusRefusal {
  id: string;
  message: string;
  /** The refusal's `details.reason` (STOCK_ON_HAND, STOCK_IN_TRANSIT, …), when it has one. */
  reason?: string;
}

/**
 * Moves many products to one status (the list's bulk action). Each goes
 * through the same save and guards as one edit; one the guards refuse (an
 * archive with stock on hand) is reported and the others still move.
 */
export async function setProductsStatus(
  ids: string[],
  status: ProductStatus,
  ctx: ProductServiceContext,
): Promise<{ moved: number; refused: ProductStatusRefusal[] }> {
  const valid = [...new Set(ids.filter((id) => OBJECT_ID.test(id)))];
  let moved = 0;
  const refused: ProductStatusRefusal[] = [];
  for (const id of valid) {
    const [existing] = await db.select({ status: products.status }).from(products).where(eq(products._id, storedId(id))).limit(1);
    if (!existing || existing.status === status) continue;
    try {
      await updateProduct(id, { status }, ctx);
      moved += 1;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const reason = error.details?.reason;
      refused.push({ id, message: error.message, ...(typeof reason === "string" ? { reason } : {}) });
    }
  }
  return { moved, refused };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ProductRef {
  _id: string;
  name: string;
}

export interface ProductListRow {
  _id: string;
  name: string;
  kind: ProductKind;
  status: ProductStatus;
  sku?: string;
  barcode?: string;
  price: number;
  priceRange?: { min: number; max: number };
  comparePrice?: number;
  /** Only for callers that may see cost. */
  cost?: number;
  image?: string;
  category: ProductRef | null;
  brand: ProductRef | null;
  unit: { _id: string; name: string; symbol: string; decimals: number } | null;
  /** Cache across branches; read through the policy flags below, never compared raw in a screen. */
  stock: number;
  tracksStock: boolean;
  allowsOversell: boolean;
  variantCount: number;
  taxGroupId: string | null;
  /** A combo's figure for the stock column and its warnings (lib/products/combo-store.ts). */
  combo?: ComboListFacts;
  /** Posmic D-835: an electronics shop's device facts for its list (its specification's RAM and storage, the warranty). */
  device?: { ramGb: number | null; storageGb: number | null; warrantyMonths: number | null };
  /** Posmic D-835: an auto parts shop's part facts for its list (its specification's condition and line, "10W-40 · API SN"). */
  part?: { condition: string | null; line: string };
  createdAt: string;
  updatedAt: string;
}

export interface ProductListQuery {
  page?: number;
  limit?: number;
  search?: string | null;
  /** `all` includes archived; absent hides them. */
  status?: ProductStatus | "all" | null;
  kind?: ProductKind | null;
  categoryId?: string | null;
  brandId?: string | null;
  taxGroupId?: string | null;
  stock?: "in" | "out" | null;
  /** Created in this window (the period picker). */
  from?: Date | null;
  to?: Date | null;
  sortBy?: string | null;
  sortOrder?: "asc" | "desc";
  /** Posmic D-836: a pharmacy's medicine filters (a product with no medicine matches none of them but `prescription: no`). */
  prescription?: "yes" | "no" | null;
  dosageForm?: string | null;
  medicineStorage?: string | null;
  /** Posmic D-835: an electronics shop's specification filters (a product with no specification matches none). */
  ramGb?: number | null;
  storageGb?: number | null;
  network?: string | null;
  /** Posmic D-835: an auto parts shop's specification filters (a product with no specification matches none). */
  partCondition?: string | null;
  viscosity?: string | null;
}

export const PRODUCT_SORT_FIELDS = ["name", "price", "createdAt", "updatedAt", "stock"] as const;

/** The rows a product list answers with, as a condition on `products` (none: every product). */
export type ProductListFilter = SQL | undefined;

/**
 * The SQL form of `isProductAvailable` (lib/products/stock-policy.ts) over
 * the product's stock cache, for a list's "in stock" filter. Must stay in
 * step with those helpers — a product the filter hides but the till would
 * sell (or vice versa) is a bug. `inStock` is the stock condition: the
 * cache, or a scoped viewer's own branches. Its negation is the exact
 * complement (every column here is NOT NULL), so the two partitions sum to
 * the unfiltered catalogue with nothing counted twice. A combo has no stock
 * of its own: `comboAvailable` is whether its parts allow one
 * (lib/products/combo-store.ts `comboCanBeMade`).
 */
function availableStock(inStock: SQL, comboAvailable: SQL): SQL {
  return or(
    and(
      ne(products.kind, "combo"),
      or(inStock, inArray(products.kind, ["service", "gift_card"]), eq(products.trackStock, false), eq(products.allowNegative, true)),
    ),
    // A combo: what its parts' shelves allow (lib/products/combo-availability.ts).
    and(eq(products.kind, "combo"), comboAvailable),
  )!;
}

/** The products with more than 0 on hand summed over these branches. */
function inStockAt(locationIds: readonly string[]): SQL {
  return inArray(
    products._id,
    db
      .select({ productId: stockLevels.productId })
      .from(stockLevels)
      .where(inArray(stockLevels.locationId, locationIds.map((id) => id.toLowerCase())))
      .groupBy(stockLevels.productId)
      .having(gt(sql`sum(${stockLevels.onHand})`, 0)),
  );
}

/**
 * The list's filter, shared with the export so both answer the same rows.
 * `locationIds` (G4): a viewer limited to some branches; "in stock" then
 * means stock at theirs, not the cache across every branch.
 */
export async function buildProductListFilter(query: ProductListQuery, locationIds: readonly string[] | null = null): Promise<ProductListFilter> {
  const conditions: Array<SQL | undefined> = [];
  if (query.status && query.status !== "all") conditions.push(eq(products.status, query.status));
  else if (!query.status) conditions.push(ne(products.status, "archived"));
  if (query.kind) conditions.push(eq(products.kind, query.kind));
  if (query.categoryId && OBJECT_ID.test(query.categoryId)) {
    conditions.push(inArray(products.categoryId, await expandCategoryIdsWithDescendants([storedId(query.categoryId)])));
  }
  if (query.brandId && OBJECT_ID.test(query.brandId)) conditions.push(eq(products.brandId, storedId(query.brandId)));
  if (query.taxGroupId && OBJECT_ID.test(query.taxGroupId)) conditions.push(eq(products.taxGroupId, storedId(query.taxGroupId)));
  if (query.from) conditions.push(gte(products.createdAt, query.from));
  if (query.to) conditions.push(lte(products.createdAt, query.to));
  const search = query.search?.trim();
  if (search) {
    const code = normalizeLookupCode(search);
    conditions.push(
      or(
        containsText(products.name, search),
        ...(code
          ? [
              startsWithText(products.skuNormalized, code),
              eq(products.barcodeNormalized, code),
              exists(
                db
                  .select({ one: sql`1` })
                  .from(productVariants)
                  .where(
                    and(
                      eq(productVariants.productId, products._id),
                      or(startsWithText(productVariants.skuNormalized, code), eq(productVariants.barcodeNormalized, code)),
                    ),
                  ),
              ),
            ]
          : []),
        // Posmic BT T1 Pharmacy (D-757): a pharmacy's medicine, by a generic it holds.
        ...((await medicinesOn()) ? [medicineMatches(products._id, search)] : []),
        // Posmic BT A shared (D-774): a product by a specification value; only with Specifications.
        ...((await tenantHasFeature("spec")) ? await specSearchConditions(products._id, search) : []),
        // Posmic BT HP2 (D-750): a part by its OEM/aftermarket/old number and its replacements; only an auto parts shop.
        ...((await tenantHasFeature("autoparts.vehicles")) ? partNumberSearchConditions(products._id, search) : []),
      ),
    );
  }
  if (query.prescription || query.dosageForm || query.medicineStorage) {
    const medicine = (condition: SQL) => exists(db.select({ one: sql`1` }).from(medicineProfiles).where(and(eq(medicineProfiles.productId, products._id), condition)));
    if (query.prescription === "yes") conditions.push(medicine(eq(medicineProfiles.prescriptionRequired, true)));
    if (query.prescription === "no") conditions.push(not(medicine(eq(medicineProfiles.prescriptionRequired, true))));
    if (query.dosageForm) conditions.push(medicine(sql`${medicineProfiles.dosageForm} = ${query.dosageForm}`));
    if (query.medicineStorage) conditions.push(medicine(sql`${medicineProfiles.storage} = ${query.medicineStorage}`));
  }
  if (query.ramGb || query.storageGb || query.network) {
    const spec = (condition: SQL) => exists(db.select({ one: sql`1` }).from(productSpecs).where(and(eq(productSpecs.productId, products._id), condition)));
    if (query.ramGb) conditions.push(spec(sql`${productSpecs.values} -> 'ram_gb' = to_jsonb(${query.ramGb}::numeric)`));
    if (query.storageGb) conditions.push(spec(sql`${productSpecs.values} -> 'storage_gb' = to_jsonb(${query.storageGb}::numeric)`));
    if (query.network) conditions.push(spec(sql`${productSpecs.values} ->> 'network' = ${query.network}`));
  }
  if (query.partCondition || query.viscosity) {
    const spec = (condition: SQL) => exists(db.select({ one: sql`1` }).from(productSpecs).where(and(eq(productSpecs.productId, products._id), condition)));
    if (query.partCondition) conditions.push(spec(sql`${productSpecs.values} ->> 'part_condition' = ${query.partCondition}`));
    if (query.viscosity) conditions.push(spec(sql`${productSpecs.values} ->> 'viscosity' = ${query.viscosity}`));
  }
  if (query.stock === "in" || query.stock === "out") {
    // A scoped viewer's stock in place of the cache.
    const available = availableStock(locationIds !== null ? inStockAt(locationIds) : gt(products.stock, 0), comboCanBeMade(locationIds));
    conditions.push(query.stock === "in" ? available : not(available));
  }
  return and(...conditions);
}

type NamedRow = { _id: string; name: string };

/** Names by id for the ids given (the list's category, brand and unit columns). */
async function namesById<T extends NamedRow>(read: (ids: string[]) => Promise<T[]>, ids: Array<string | null | undefined>): Promise<Map<string, T>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();
  return new Map((await read(unique)).map((row) => [row._id, row]));
}

const readCategoryNames = (ids: string[]) =>
  db.select({ _id: categories._id, name: categories.name }).from(categories).where(inArray(categories._id, ids));
const readBrandNames = (ids: string[]) => db.select({ _id: brands._id, name: brands.name }).from(brands).where(inArray(brands._id, ids));
const readUnits = (ids: string[]) =>
  db.select({ _id: units._id, name: units.name, symbol: units.symbol, decimals: units.decimals }).from(units).where(inArray(units._id, ids));

/** What a list row reads of a product: its own fields and how many variants it has. */
const LIST_COLUMNS = {
  _id: products._id,
  name: products.name,
  kind: products.kind,
  status: products.status,
  sku: products.sku,
  barcode: products.barcode,
  price: products.price,
  priceRangeMin: products.priceRangeMin,
  priceRangeMax: products.priceRangeMax,
  comparePrice: products.comparePrice,
  cost: products.cost,
  images: products.images,
  categoryId: products.categoryId,
  brandId: products.brandId,
  unitId: products.unitId,
  taxGroupId: products.taxGroupId,
  stock: products.stock,
  trackStock: products.trackStock,
  allowNegative: products.allowNegative,
  warrantyMonths: products.warrantyMonths,
  createdAt: products.createdAt,
  updatedAt: products.updatedAt,
  variantCount: sql<number>`(select count(*) from ${productVariants} where ${productVariants.productId} = ${products._id})::int`,
};

export async function listProducts(
  query: ProductListQuery,
  /** `locationIds` (G4): the viewer's branches when limited to some; null or absent for every branch. */
  options: { canViewCost?: boolean; locationIds?: readonly string[] | null } = {},
): Promise<ListResult<ProductListRow>> {
  const locationIds = options.locationIds ?? null;
  const filter = await buildProductListFilter(query, locationIds);
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20)));
  const field = (PRODUCT_SORT_FIELDS as readonly string[]).includes(query.sortBy ?? "") ? (query.sortBy as (typeof PRODUCT_SORT_FIELDS)[number]) : "createdAt";
  const direction = query.sortOrder === "asc" ? asc : desc;
  const sortColumns = { name: products.name, price: products.price, createdAt: products.createdAt, updatedAt: products.updatedAt, stock: products.stock };
  const sortColumn =
    field === "stock" && locationIds !== null
      ? // G4: by the scope's stock, which no index holds.
        sql`coalesce((select sum(${stockLevels.onHand}) from ${stockLevels} where ${stockLevels.productId} = ${products._id} and ${inArray(
          stockLevels.locationId,
          locationIds.map((id) => id.toLowerCase()),
        )}), 0)`
      : sortColumns[field];

  const [rows, [{ total }]] = await Promise.all([
    db
      .select(LIST_COLUMNS)
      .from(products)
      .where(filter)
      .orderBy(direction(sortColumn), direction(products._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(products).where(filter),
  ]);
  // G4: a viewer limited to some branches reads their stock, not the cache across every branch.
  const scopedStock = locationIds !== null ? await stockWithin(rows.map((row) => row._id), locationIds) : null;
  const comboRows = rows.filter((row) => row.kind === "combo");
  const comboFacts =
    comboRows.length > 0
      ? await comboListFacts(comboRows, { locationIds, canViewCost: options.canViewCost === true, currency: await businessCurrency() })
      : new Map<string, ComboListFacts>();

  const [categoryNames, brandNames, unitRows, deviceSpecs, partSpecs] = await Promise.all([
    namesById(readCategoryNames, rows.map((row) => row.categoryId)),
    namesById(readBrandNames, rows.map((row) => row.brandId)),
    namesById(readUnits, rows.map((row) => row.unitId)),
    deviceSpecsOf(rows.map((row) => row._id)),
    partSpecsOf(rows.map((row) => row._id)),
  ]);

  const items = rows.map((row): ProductListRow => {
    const category = row.categoryId ? categoryNames.get(row.categoryId) : undefined;
    const brand = row.brandId ? brandNames.get(row.brandId) : undefined;
    const unit = row.unitId ? unitRows.get(row.unitId) : undefined;
    const combo = comboFacts.get(row._id);
    return serializeRows<ProductListRow>({
      _id: row._id,
      name: row.name,
      kind: row.kind ?? "stock",
      status: row.status,
      sku: row.sku ?? undefined,
      barcode: row.barcode ?? undefined,
      price: row.price,
      priceRange: row.priceRangeMin !== null && row.priceRangeMax !== null ? { min: row.priceRangeMin, max: row.priceRangeMax } : undefined,
      comparePrice: row.comparePrice ?? undefined,
      ...(options.canViewCost && typeof row.cost === "number" ? { cost: row.cost } : {}),
      image: row.images?.[0],
      category: category ? { _id: category._id, name: category.name } : null,
      brand: brand ? { _id: brand._id, name: brand.name } : null,
      unit: unit ? { _id: unit._id, name: unit.name, symbol: unit.symbol, decimals: unit.decimals } : null,
      stock: scopedStock ? (scopedStock.get(row._id) ?? 0) : (row.stock ?? 0),
      tracksStock: productTracksStock(row),
      allowsOversell: productAllowsOversell(row),
      variantCount: row.variantCount ?? 0,
      taxGroupId: row.taxGroupId ?? null,
      ...(combo ? { combo } : {}),
      ...(deviceSpecs ? { device: { ramGb: deviceSpecs.get(row._id)?.ramGb ?? null, storageGb: deviceSpecs.get(row._id)?.storageGb ?? null, warrantyMonths: row.warrantyMonths ?? null } } : {}),
      ...(partSpecs ? { part: partSpecs.get(row._id) ?? { condition: null, line: "" } } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  });
  return listResult(items, page, limit, total);
}

/**
 * Posmic D-835: the RAM and storage of the page's products, from their specification, for an electronics shop's list
 * (`electronics.devices`); null for any other shop, whose rows carry no device facts.
 */
async function deviceSpecsOf(productIds: readonly string[]): Promise<Map<string, { ramGb: number | null; storageGb: number | null }> | null> {
  if (!(await tenantHasFeature("electronics.devices"))) return null;
  const specs = new Map<string, { ramGb: number | null; storageGb: number | null }>();
  if (productIds.length === 0) return specs;
  const rows = await db.select({ productId: productSpecs.productId, values: productSpecs.values }).from(productSpecs).where(inArray(productSpecs.productId, [...productIds]));
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  for (const row of rows) specs.set(row.productId, { ramGb: number(row.values.ram_gb), storageGb: number(row.values.storage_gb) });
  return specs;
}

/**
 * Posmic D-835: the condition and specification line of the page's products, for an auto parts shop's list
 * (`autoparts.vehicles`); null for any other shop, whose rows carry no part facts.
 */
async function partSpecsOf(productIds: readonly string[]): Promise<Map<string, { condition: string | null; line: string }> | null> {
  if (!(await tenantHasFeature("autoparts.vehicles"))) return null;
  const specs = new Map<string, { condition: string | null; line: string }>();
  if (productIds.length === 0) return specs;
  const rows = await db.select({ productId: productSpecs.productId, values: productSpecs.values }).from(productSpecs).where(inArray(productSpecs.productId, [...productIds]));
  for (const row of rows) specs.set(row.productId, partListFacts(row.values));
  return specs;
}

export type ProductDetail = Omit<ProductRecord, "loyaltyEarnPercent" | "combo" | "createdAt" | "updatedAt"> & {
  /** Null: it takes its category chain's, then Settings → Loyalty. */
  loyaltyEarnPercent?: number | null;
  /** A combo's settings and its parts as the editor shows them; only on a `combo`. */
  combo?: ComboDetail;
  category: ProductRef | null;
  brand: ProductRef | null;
  unit: { _id: string; name: string; symbol: string; decimals: number } | null;
  tracksStock: boolean;
  allowsOversell: boolean;
  createdAt: string;
  updatedAt: string;
};

/** A product as the editor and the detail screen read it. Cost is stripped without `canViewCost`. */
export async function getProductDetail(id: string, options: { canViewCost?: boolean } = {}): Promise<ProductDetail> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Product");
  const product = await loadProduct(storedId(id));
  if (!product) throw new NotFoundError("Product");
  const [category, brand, unit] = await Promise.all([
    product.categoryId ? readCategoryNames([product.categoryId]).then((rows) => rows[0] ?? null) : null,
    product.brandId ? readBrandNames([product.brandId]).then((rows) => rows[0] ?? null) : null,
    product.unitId ? readUnits([product.unitId]).then((rows) => rows[0] ?? null) : null,
  ]);
  const { combo, ...own } = product;
  const detail = serializeRows<ProductDetail>({
    ...own,
    ...(combo ? { combo: await comboDetailOf(combo, { canViewCost: options.canViewCost }) } : {}),
    category: category ? { _id: category._id, name: category.name } : null,
    brand: brand ? { _id: brand._id, name: brand.name } : null,
    unit,
    tracksStock: productTracksStock(product),
    allowsOversell: productAllowsOversell(product),
  });
  detail.categoryId ??= null;
  detail.brandId ??= null;
  detail.unitId ??= null;
  detail.taxGroupId ??= null;
  detail.loyaltyEarnPercent ??= null;
  detail.defaultSupplierId ??= null;
  detail.availableAt = cleanBranchIds(detail.availableAt);
  detail.branchPrices = cleanBranchPrices(detail.branchPrices, detail.variants.map((variant) => variant._id)).entries;
  const pricedGroups = await existingGroupIds((detail.groupPrices ?? []).map((entry) => entry?.groupId));
  detail.groupPrices = cleanGroupPrices(detail.groupPrices, detail.variants.map((variant) => variant._id), pricedGroups).entries;
  if (!options.canViewCost) {
    delete detail.cost;
    for (const variant of detail.variants) delete variant.cost;
  }
  return detail;
}
