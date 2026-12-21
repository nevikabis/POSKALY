import "server-only";

import { createHash } from "node:crypto";
import { and, asc, inArray, like, ne, or, sql } from "drizzle-orm";
import { postOpeningStockSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { cleanScannedCode, normalizeLookupCode } from "@/lib/catalog/barcodes";
import { csvLine, parseCsv } from "@/lib/catalog/csv";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { canApproveStock, type InventoryActor } from "@/lib/inventory/inventory-actor";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { batchNumberOf } from "@/lib/inventory/batch-number";
import { idOf, readStockProducts, type StockProductRow } from "@/lib/inventory/stock-db";
import { MAX_STOCK_LINES } from "@/lib/inventory/stock-lines";
import { isKnownCost, roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { StockLedgerResult } from "@/lib/inventory/stock-types";
import { db } from "@/lib/pg/client";
import { locations, products, productVariants, stockLevels, stockMovements } from "@/lib/pg/schema";
import { inStockTransaction, type Executor } from "@/lib/pg/transaction";
import { resolveItemCost } from "@/lib/products/item-cost";
import { productTracksStock } from "@/lib/products/stock-policy";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Opening stock from a CSV: the units a business already holds when it starts
 * using the system, branch by branch, as `opening` movements through the ledger.
 *
 * Columns (header names, any order, any case): `sku` or `barcode` (or `code`)
 * to name the item — a variant's own SKU or barcode for a product with
 * variants — `location` (a branch's code or name), `qty`, and `unit_cost`
 * (optional: absent, the item's own cost is used; neither known leaves the
 * cost unknown, never 0).
 *
 * A preview checks every row and says what it will do; the import is all or
 * nothing — one transaction for the whole file, keyed on the file's content
 * and the caller's key, so a retried upload changes nothing the second time.
 *
 * Opening stock is the start of an item's history at a branch, so a row whose
 * item already has movements there is refused (the owner's decision): it would
 * add to what the ledger holds. An adjustment or a stock count changes it.
 */

export const MAX_OPENING_ROWS = 2000;

export interface OpeningPreviewRow {
  /** The row number the spreadsheet shows. */
  row: number;
  code: string;
  location: string;
  productId?: string;
  variantId?: string | null;
  name?: string;
  locationId?: string;
  locationName?: string;
  qty?: number;
  unitCost?: number;
  /** Where the cost came from: the file, or the item's own cost. */
  costSource?: "file" | "item";
  /** G11: the batch number and expiry (`batch`, `expiry` columns), for an item with Track batches on. */
  batch?: string;
  expiry?: string | null;
  /** What the branch holds now; an item with any stock history there is refused. */
  onHandNow?: number;
  error?: string;
}

export interface OpeningPreview {
  rows: OpeningPreviewRow[];
  valid: number;
  invalid: number;
  units: number;
  /** Σ qty × cost over the rows whose cost is known (absent for a viewer without `products.view_cost`). */
  value?: number;
  /** Rows whose cost is not known at all. */
  unknownCost: number;
}

const header = (values: Record<string, string>, ...names: string[]) => {
  const keys = Object.keys(values);
  for (const name of names) {
    const key = keys.find((candidate) => candidate.trim().toLowerCase().replace(/[\s-]+/g, "_") === name);
    if (key !== undefined && values[key].trim() !== "") return values[key].trim();
  }
  return "";
};

function parseNumber(text: string): number | null {
  if (!text) return null;
  // Spreadsheets in comma-decimal locales write 2,5.
  const value = Number(text.replace(/\s/g, "").replace(/,(?=\d{1,6}$)/, "."));
  return Number.isFinite(value) ? value : null;
}

type ProductRow = StockProductRow;

type Match = { product: ProductRow; variant?: ProductRow["variants"][number] };

export const HAS_HISTORY = "This item already has stock movements at this branch: change it with an adjustment or a stock count";

export const itemAt = (row: { productId?: unknown; variantId?: unknown; locationId?: unknown }) =>
  `${String(row.productId)}|${row.variantId ? String(row.variantId) : ""}|${String(row.locationId)}`;

/** A level the ledger has moved: one only a reorder point created has neither. */
export const hasHistory = (level: { onHand: number; lastMovementAt?: Date | null }) => Boolean(level.lastMovementAt) || level.onHand !== 0;

/** The levels of these rows' items at their branches, by `itemAt` (in the caller's transaction when given one). */
export async function levelsFor(
  rows: ReadonlyArray<{ productId?: string; locationId?: string }>,
  executor: Executor = db,
): Promise<Map<string, { onHand: number; lastMovementAt?: Date | null }>> {
  if (rows.length === 0) return new Map();
  const levels = await executor
    .select({
      productId: stockLevels.productId,
      variantId: stockLevels.variantId,
      locationId: stockLevels.locationId,
      onHand: stockLevels.onHand,
      lastMovementAt: stockLevels.lastMovementAt,
    })
    .from(stockLevels)
    .where(
      and(
        inArray(stockLevels.productId, [...new Set(rows.map((row) => idOf(row.productId)))]),
        inArray(stockLevels.locationId, [...new Set(rows.map((row) => idOf(row.locationId)))]),
      ),
    );
  return new Map(levels.map((level) => [itemAt(level), level]));
}

/** Whether the ledger holds movements under this opening import's key: the import, or the product's opening stock, ran already. */
export async function openingWritten(key: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor
    .select({ _id: stockMovements._id })
    .from(stockMovements)
    .where(like(stockMovements.key, `opening:${key.replace(/[\\%_]/g, "\\$&")}:%`))
    .limit(1);
  return Boolean(row);
}

/** Every item a code names: products without variants by their own code, variants by theirs. */
function matchesFor(code: string, products: readonly ProductRow[]): Match[] | "product_with_variants" {
  const matches: Match[] = [];
  let parentHit = false;
  for (const product of products) {
    const variants = product.variants;
    if (product.skuNormalized === code || product.barcodeNormalized === code) {
      if (variants.length === 0) matches.push({ product });
      else parentHit = true;
    }
    for (const variant of variants) {
      if (variant.skuNormalized === code || variant.barcodeNormalized === code) matches.push({ product, variant });
    }
  }
  return matches.length === 0 && parentHit ? "product_with_variants" : matches;
}

/** Reads and checks the file. Rows that cannot be imported carry their reason. */
export async function previewOpeningStock(csvText: string, actor: InventoryActor): Promise<OpeningPreview> {
  return withoutHiddenCost(await checkOpeningStock(csvText, actor), actor);
}

/**
 * Costs leave the server only with `products.view_cost`: without it a row
 * keeps no cost (the item's own cost would otherwise be read off a preview of
 * a file that gave none) and the preview no value.
 */
function withoutHiddenCost(preview: OpeningPreview, actor: InventoryActor): OpeningPreview {
  if (actor.canViewCost) return preview;
  return {
    ...preview,
    rows: preview.rows.map(({ unitCost: _unitCost, costSource: _costSource, ...row }) => row),
    value: undefined,
  };
}

/**
 * The check itself, costs included. `replaying` (the import's own retry of a
 * file it already wrote) lets the history the first run made through.
 */
async function checkOpeningStock(
  csvText: string,
  actor: InventoryActor,
  options: { replaying?: boolean } = {},
): Promise<OpeningPreview> {
  const { records } = parseCsv(csvText);
  if (records.length === 0) throw new ValidationError({ file: ["The file has no rows under its header"] });
  if (records.length > MAX_OPENING_ROWS) throw new ValidationError({ file: [`A file holds up to ${MAX_OPENING_ROWS} rows; split it`] });

  const raw = records.map((record) => ({
    row: record.row,
    code: cleanScannedCode(header(record.values, "sku", "barcode", "code")),
    location: header(record.values, "location", "branch"),
    qtyText: header(record.values, "qty", "quantity"),
    costText: header(record.values, "unit_cost", "cost", "unitcost"),
    // G11: optional, for items kept by batch.
    batchText: header(record.values, "batch", "lot", "batch_number"),
    expiryText: header(record.values, "expiry", "expiry_date", "expires"),
  }));

  const codes = [...new Set(raw.map((row) => normalizeLookupCode(row.code)).filter(Boolean))];
  const [byId, branches] = await Promise.all([
    codes.length
      ? readStockProducts(db, {
          where: and(
            ne(products.status, "archived"),
            or(
              inArray(products.skuNormalized, codes),
              inArray(products.barcodeNormalized, codes),
              inArray(
                products._id,
                db
                  .select({ productId: productVariants.productId })
                  .from(productVariants)
                  .where(or(inArray(productVariants.skuNormalized, codes), inArray(productVariants.barcodeNormalized, codes))),
              ),
            ),
          ),
        })
      : Promise.resolve(new Map<string, ProductRow>()),
    // In the order the branches were made, as Mongo's natural order gave them.
    db
      .select({ _id: locations._id, name: locations.name, code: locations.code })
      .from(locations)
      .where(and(sql`${locations.isActive}`, sql`${locations.stocksInventory}`))
      .orderBy(asc(locations.createdAt), asc(locations._id)),
  ]);
  const productRows = [...byId.values()];

  const locationFor = (text: string) => {
    const wanted = text.trim().toLowerCase();
    return (
      branches.find((location) => (location.code ?? "").toLowerCase() === wanted) ??
      branches.find((location) => location.name.trim().toLowerCase() === wanted)
    );
  };

  const seen = new Map<string, number>();
  const rows: OpeningPreviewRow[] = raw.map((entry) => {
    const base: OpeningPreviewRow = { row: entry.row, code: entry.code, location: entry.location };
    const fail = (error: string): OpeningPreviewRow => ({ ...base, error });

    if (!entry.code) return fail("No SKU or barcode");
    const found = matchesFor(normalizeLookupCode(entry.code), productRows);
    if (found === "product_with_variants") return fail("This code names a product with variants: use the variant's SKU or barcode");
    if (found.length === 0) return fail("No product or variant has this SKU or barcode");
    if (found.length > 1) return fail("Several items share this code: use a barcode");
    const { product, variant } = found[0]!;
    if (!productTracksStock(product)) return fail("This product does not hold stock");
    const name = variant ? `${product.name} / ${variant.name}` : product.name;

    const location = locationFor(entry.location);
    if (!entry.location) return fail("No branch");
    if (!location) return fail("No branch that holds stock has this code or name");
    if (!canAccessLocation(actor.scope, location._id)) return fail("You do not work at this branch");

    const qty = parseNumber(entry.qtyText);
    if (qty === null || qty <= 0) return fail("The quantity must be a number above 0");
    const places = product.unit?.decimals ?? 0;
    if (!isValidQuantity(qty, places)) return fail(places === 0 ? "This product is counted in whole units" : `This unit allows up to ${places} decimals`);

    let unitCost: number | undefined;
    let costSource: OpeningPreviewRow["costSource"];
    if (entry.costText) {
      const cost = parseNumber(entry.costText);
      if (cost === null || cost < 0) return fail("The unit cost must be a number, not negative");
      unitCost = roundCost(cost);
      costSource = "file";
    } else {
      const fallback = resolveItemCost({ product, variant });
      if (fallback !== undefined) {
        unitCost = fallback;
        costSource = "item";
      }
    }

    // G11: a batch number and expiry for an item kept by batch; one item may open in several batches.
    const expiry = entry.expiryText.trim() || null;
    if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return fail("Write the expiry as YYYY-MM-DD");
    // An expiry alone names the batch after its day.
    const batch = product.trackBatches === true ? batchNumberOf(entry.batchText, expiry) : "";
    if (product.trackBatches === true && !batch) return fail("This item is kept by batch: add its batch number or expiry date");

    const key = `${product._id}|${variant?._id ?? ""}|${location._id}|${batch}`;
    if (seen.has(key)) return fail(`The same item and branch are on row ${seen.get(key)} already`);
    seen.set(key, entry.row);

    return {
      ...base,
      productId: product._id,
      variantId: variant ? variant._id : null,
      name,
      locationId: location._id,
      locationName: location.name,
      qty: roundQuantity(qty),
      ...(unitCost !== undefined ? { unitCost, costSource } : {}),
      ...(batch && product.trackBatches === true ? { batch, expiry } : {}),
    };
  });

  // What each branch holds now; an item the ledger has already moved there is not opening stock.
  const resolved = rows.filter((row) => !row.error);
  const levels = await levelsFor(resolved);
  for (const row of resolved) {
    const level = levels.get(itemAt(row));
    row.onHandNow = level?.onHand ?? 0;
    if (level && hasHistory(level) && !options.replaying) row.error = HAS_HISTORY;
  }
  const valid = rows.filter((row) => !row.error);

  return {
    rows,
    valid: valid.length,
    invalid: rows.length - valid.length,
    units: roundQuantity(valid.reduce((sum, row) => sum + (row.qty ?? 0), 0)),
    value: Math.round(valid.reduce((sum, row) => sum + (isKnownCost(row.unitCost) ? (row.qty ?? 0) * row.unitCost : 0), 0) * 100) / 100,
    unknownCost: valid.filter((row) => row.unitCost === undefined).length,
  };
}

/**
 * Imports the file: every row must be valid, or nothing is written. One
 * transaction, the ledger called in slices of its own line limit.
 */
export async function importOpeningStock(
  csvText: string,
  actor: InventoryActor,
  options: { fileName?: string; requestKey?: string } = {},
): Promise<{ preview: OpeningPreview; imported: number; replayed: boolean }> {
  // The same file with the same key is a replay; the content alone keys it when no key is given.
  const key = createHash("sha256").update(`${actor.userId}:${options.requestKey ?? ""}:${csvText}`).digest("hex").slice(0, 32);
  // G6: opening stock moves stock and no one approves it, so with "Another person approves" on it is an approver's.
  if (!canApproveStock(actor) && normalizeInventorySettings((await getSettingsLean()).inventory).separateApprover) {
    throw new AuthorizationError("Opening stock is imported by someone who can approve stock changes: Settings → Inventory asks for another person to approve");
  }
  // Written once already (all or nothing): the ledger answers the replay, and the history is its own.
  const replaying = await openingWritten(key);

  const preview = await checkOpeningStock(csvText, actor, { replaying });
  if (preview.invalid > 0) {
    throw new ValidationError(
      Object.fromEntries(preview.rows.filter((row) => row.error).slice(0, 50).map((row) => [`row ${row.row}`, [row.error as string]])),
    );
  }

  const lines = preview.rows.map((row) => ({
    productId: row.productId!,
    variantId: row.variantId ?? null,
    locationId: row.locationId!,
    qty: row.qty!,
    kind: "opening" as const,
    ...(row.unitCost !== undefined ? { unitCost: row.unitCost } : {}),
    ref: `r${row.row}`,
    ...(row.batch ? { batches: [{ number: row.batch, expiry: row.expiry ?? null, qty: row.qty! }] } : {}),
  }));

  const results = await inStockTransaction("inventory.opening.import", async (tx) => {
    if (!replaying) {
      // Again inside the transaction: a sale between the preview and now would
      // otherwise slip under the rule. A level moved after this read conflicts
      // with the ledger's write and the transaction runs again.
      const levels = await levelsFor(preview.rows, tx);
      const moved = preview.rows.filter((row) => {
        const level = levels.get(itemAt(row));
        return level !== undefined && hasHistory(level);
      });
      if (moved.length > 0) {
        throw new ValidationError(Object.fromEntries(moved.slice(0, 50).map((row) => [`row ${row.row}`, [HAS_HISTORY]])));
      }
    }
    const answers: StockLedgerResult[] = [];
    for (let start = 0; start < lines.length; start += MAX_STOCK_LINES) {
      answers.push(
        await applyStockMovements(lines.slice(start, start + MAX_STOCK_LINES), {
          key: `opening:${key}:${start / MAX_STOCK_LINES}`,
          actor: { userId: actor.userId, name: actor.name },
          source: { kind: "opening_import", ...(options.fileName ? { number: options.fileName.slice(0, 60) } : {}) },
          reason: "Opening stock",
          tx,
        }),
      );
    }
    return answers;
  });

  for (const result of results) await result.afterCommit();
  const replayed = results.every((result) => result.replayed);
  if (!replayed) {
    // accounting: opening_stock
    await postOpeningStockSafely(key);
    await audit(actor.audit, {
      action: "IMPORT",
      resource: "inventory",
      resourceName: options.fileName ?? "opening stock",
      changes: { summary: `Imported opening stock: ${preview.valid} rows, ${preview.units} units`, after: { rows: preview.valid, units: preview.units, value: preview.value } },
    });
  }
  return { preview: withoutHiddenCost(preview, actor), imported: preview.valid, replayed };
}

/** The sample file the screen offers, line by line. */
export function openingStockSampleLines(): string[] {
  return [
    csvLine(["sku", "barcode", "location", "qty", "unit_cost", "batch", "expiry"]),
    csvLine(["TEE-S", "", "MAIN", 12, 4.5, "", ""]),
    csvLine(["", "4006381333931", "Main Branch", 30, "", "", ""]),
    csvLine(["RICE-1KG", "", "MAIN", 25.5, 1.2, "L2410A", "2027-03-31"]),
  ];
}
