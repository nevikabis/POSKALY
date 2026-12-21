import "server-only";

import { and, asc, count, desc, eq, gt, ilike, inArray, ne, sql } from "drizzle-orm";
import { postStockCountSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess, canAccessLocation } from "@/lib/access/scope";
import { audit, auditCreate } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { isValidId, newId } from "@/lib/ids";
import { recordAppliedAdjustment } from "@/lib/inventory/adjustments";
import { countedSerial, countSerialItem, recordCountedSerial, writeOffUncountedSerials } from "@/lib/inventory/serials";
import {
  countAdjustmentLines,
  lineVariance,
  summarizeCount,
  type CountSummary,
  type StockCountScope,
  type StockCountStatus,
} from "@/lib/inventory/count-rules";
import type { InventoryActor, InventoryViewer } from "@/lib/inventory/inventory-actor";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import { actorOf, idOf, inScope, itemKey, locationNames, readLocations, readStockProducts, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { resolveStockItems } from "@/lib/inventory/stock-items";
import { normalizeBatchNumber } from "@/lib/inventory/stock-lines";
import { isKnownCost, roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { stockAdjustments, stockBatches, stockCountLines, stockCounts, stockLevels, stockMovements, type StockCountBatchCount } from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { productTracksStock } from "@/lib/products/stock-policy";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Stock counts: a count sheet per branch, counted by hand or with a scanner,
 * and — on approval — one `count` adjustment through the ledger for every
 * line that differs (lib/inventory/count-rules.ts has the workflow).
 *
 * Several people may count one sheet at once: each line is its own row
 * (`stock_count_lines`), a scan adds one unit to its row in one statement
 * (`counted = counted + 1`, or a compare-and-set from none), and nothing
 * touches stock until the approval, which is one transaction with the count
 * turning `approved`. Adding lines and typing figures take the sheet's row
 * first, so two of them never interleave.
 *
 * A line's `expected` is what the branch holds when the line is first counted
 * (typed or scanned), not when it joined the sheet (the owner's decision): a
 * sale in between is then not taken off twice, and a sale after the count is
 * kept, as the approval applies `counted − expected`. Correcting a counted
 * figure keeps the expected it was counted against.
 *
 * An item sits on one open count of a branch at a time (G2): two sheets that
 * both found Rice 2 short would each take the 2 off at their approval, leaving
 * the books 2 below the shelf. Starting a full count, adding an item or
 * scanning one that another open count holds is refused (409
 * `ITEM_ON_OPEN_COUNT`). Two sheets that slipped past it (a start at the same
 * instant, or sheets opened before the rule) are caught at approval: a line
 * another count corrected after it was counted here is not applied and names
 * that count (`supersededBy`).
 */

export const MAX_COUNT_LINES = 5000;
const OPEN_STATUSES: StockCountStatus[] = ["counting", "submitted"];

/** The item is on another open count of the branch: count it there, or close that count first. */
export class ItemOnOpenCountError extends ConflictError {
  constructor(items: ReadonlyArray<{ name: string; count: string }>) {
    const named = items
      .slice(0, 3)
      .map((item) => `${item.name} (${item.count})`)
      .join(", ");
    const more = items.length > 3 ? ` and ${items.length - 3} more` : "";
    const one = items.length === 1;
    super(
      `${named}${more} ${one ? "is" : "are"} on another open count at this branch. Count ${one ? "it" : "them"} there, or finish or cancel that count first.`,
      { items: items.slice(0, 50) },
    );
    this.name = "ItemOnOpenCountError";
    this.code = "ITEM_ON_OPEN_COUNT";
  }
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

type CountRow = typeof stockCounts.$inferSelect;
type CountLineRow = typeof stockCountLines.$inferSelect;

/** One count as the service works with it: the row and its lines, in order. */
interface CountDoc extends CountRow {
  lines: CountLineRow[];
}

/** A line before it is written: what `stock_count_lines` takes, less the row's own keys. */
type NewCountLine = Omit<typeof stockCountLines.$inferInsert, "_id" | "stockCountId" | "position">;

async function withLines(executor: Executor, rows: readonly CountRow[]): Promise<CountDoc[]> {
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(stockCountLines)
    .where(inArray(stockCountLines.stockCountId, rows.map((row) => row._id)))
    .orderBy(asc(stockCountLines.stockCountId), asc(stockCountLines.position));
  const byCount = new Map<string, CountLineRow[]>();
  for (const line of lines) byCount.set(line.stockCountId, [...(byCount.get(line.stockCountId) ?? []), line]);
  return rows.map((row) => ({ ...row, lines: byCount.get(row._id) ?? [] }));
}

async function findCount(executor: Executor, where: ReturnType<typeof eq>): Promise<CountDoc | null> {
  const [row] = await executor.select().from(stockCounts).where(where).limit(1);
  if (!row) return null;
  return (await withLines(executor, [row]))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface StockCountLineView {
  productId: string;
  variantId: string | null;
  name: string;
  variantName?: string;
  sku?: string;
  barcode?: string;
  unit: { symbol: string; decimals: number } | null;
  expected: number;
  counted: number | null;
  variance: number | null;
  countedBy?: string;
  /** Only with `products.view_cost`: the branch's average now, and the variance at it. */
  unitCost?: number;
  varianceValue?: number;
  /** The count that corrected this item after it was counted here: the approval did not apply this line. */
  supersededBy?: string;
  /** G11: the item is kept by batch; its batches at the branch now, and what was found of each. */
  trackBatches?: boolean;
  batches?: Array<{ number: string; expiry: string | null; onHand: number; counted: number | null }>;
  noBatchCounted?: number | null;
  /** Where the item sits at the branch, the order the sheet walks (lib/inventory/bins.ts). */
  bin?: string;
}

export interface StockCountView {
  id: string;
  number: string;
  location: { id: string; name: string };
  status: StockCountStatus;
  scope: StockCountScope;
  note?: string;
  lines: StockCountLineView[];
  summary: CountSummary;
  startedBy?: string;
  createdAt: string;
  submittedAt?: string;
  decidedAt?: string;
  decidedBy?: string;
  adjustmentId?: string;
  /** Settings → Inventory asks for approval of counts. */
  approvalRequired: boolean;
  can: { count: boolean; finish: boolean; approve: boolean; cancel: boolean };
}

export interface StockCountListRow {
  id: string;
  number: string;
  location: { id: string; name: string };
  status: StockCountStatus;
  scope: StockCountScope;
  summary: CountSummary;
  startedBy?: string;
  createdAt: string;
}

interface CountPolicy {
  /** Settings → Inventory asks for approval of counts. */
  needsApproval: boolean;
  /** "Another person approves" (G6): whoever finished a count does not approve it, and only an approver cancels one that waits. */
  separate: boolean;
}

async function countPolicy(): Promise<CountPolicy> {
  const inventory = normalizeInventorySettings((await getSettingsLean()).inventory);
  return { needsApproval: inventory.countApproval, separate: inventory.separateApprover };
}

function finishedBy(doc: Pick<CountRow, "submittedByUserId">, viewer: Pick<InventoryViewer, "userId">): boolean {
  return Boolean(doc.submittedByUserId) && doc.submittedByUserId === idOf(viewer.userId);
}

function permissionsFor(doc: Pick<CountRow, "status" | "locationId" | "submittedByUserId">, viewer: InventoryViewer, policy: CountPolicy) {
  const here = canAccessLocation(viewer.scope, doc.locationId);
  const counter = here && hasPermission(viewer.permissions, "inventory.count");
  const approver = here && hasPermission(viewer.permissions, "inventory.approve");
  return {
    count: counter && doc.status === "counting",
    finish: counter && doc.status === "counting",
    approve:
      doc.status === "submitted" && (policy.needsApproval ? approver && !(policy.separate && finishedBy(doc, viewer)) : counter || approver),
    cancel:
      doc.status === "counting" ? counter || approver : doc.status === "submitted" ? (policy.separate ? approver : counter || approver) : false,
  };
}

async function viewCount(doc: CountDoc, viewer: InventoryViewer): Promise<StockCountView> {
  const productIds = [...new Set(doc.lines.map((line) => line.productId))];
  const [names, products, levels, policy] = await Promise.all([
    locationNames([doc.locationId]),
    readStockProducts(db, { ids: productIds }),
    // The bins always; the cost only for a viewer who may see it.
    productIds.length
      ? db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, avgCost: stockLevels.avgCost, bin: stockLevels.bin })
          .from(stockLevels)
          .where(and(eq(stockLevels.locationId, doc.locationId), inArray(stockLevels.productId, productIds)))
      : Promise.resolve([]),
    countPolicy(),
  ]);
  const costOf = new Map(
    viewer.canViewCost ? levels.filter((level) => isKnownCost(level.avgCost)).map((level) => [itemKey(level), level.avgCost as number]) : [],
  );
  const binOf = new Map(levels.filter((level) => level.bin).map((level) => [itemKey(level), level.bin as string]));
  // G11: the batches of the items kept by batch, at this branch now.
  const batched = new Set([...products.values()].filter((product) => product.trackBatches === true).map((product) => product._id));
  const heldBatches = batched.size
    ? await db
        .select({ productId: stockBatches.productId, variantId: stockBatches.variantId, number: stockBatches.number, expiry: stockBatches.expiry, onHand: stockBatches.onHand })
        .from(stockBatches)
        .where(and(eq(stockBatches.locationId, doc.locationId), inArray(stockBatches.productId, [...batched])))
        .orderBy(sql`${stockBatches.expiry} asc nulls first`, sql`${stockBatches.number} collate "C"`)
    : [];
  const batchesOf = (line: CountLineRow) => {
    const found = new Map((line.batchCounts ?? []).map((row) => [row.number, row]));
    const rows = heldBatches
      .filter((batch) => itemKey(batch) === itemKey(line) && (batch.onHand !== 0 || found.has(batch.number)))
      .map((batch) => ({ number: batch.number, expiry: batch.expiry ?? null, onHand: batch.onHand, counted: found.get(batch.number)?.counted ?? (line.batchCounts ? 0 : null) }));
    for (const row of line.batchCounts ?? []) if (!rows.some((held) => held.number === row.number)) rows.push({ number: row.number, expiry: row.expiry ?? null, onHand: 0, counted: row.counted });
    return rows;
  };

  return {
    id: doc._id,
    number: doc.number,
    location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
    status: doc.status,
    scope: doc.scope,
    ...(doc.note ? { note: doc.note } : {}),
    lines: doc.lines.map((line): StockCountLineView => {
      const unit = products.get(line.productId)?.unit;
      const variance = lineVariance(line);
      const cost = costOf.get(itemKey(line));
      return {
        productId: line.productId,
        variantId: line.variantId ?? null,
        name: line.productName,
        ...(line.variantName ? { variantName: line.variantName } : {}),
        ...(line.sku ? { sku: line.sku } : {}),
        ...(line.barcode ? { barcode: line.barcode } : {}),
        unit: unit ? { symbol: unit.symbol, decimals: unit.decimals } : null,
        expected: line.expected,
        counted: line.counted ?? null,
        variance,
        ...(line.countedByName ? { countedBy: line.countedByName } : {}),
        ...(cost !== undefined ? { unitCost: cost, ...(variance !== null ? { varianceValue: Math.round(variance * cost * 100) / 100 } : {}) } : {}),
        ...(line.supersededBy ? { supersededBy: line.supersededBy } : {}),
        ...(batched.has(line.productId)
          ? { trackBatches: true, batches: batchesOf(line), noBatchCounted: line.batchCounts ? (line.noBatchCounted ?? 0) : null }
          : {}),
        ...(binOf.has(itemKey(line)) ? { bin: binOf.get(itemKey(line)) } : {}),
      };
    }),
    summary: summarizeCount(doc.lines),
    ...(doc.startedByName ? { startedBy: doc.startedByName } : {}),
    createdAt: doc.createdAt.toISOString(),
    ...(doc.submittedAt ? { submittedAt: doc.submittedAt.toISOString() } : {}),
    ...(doc.decidedAt ? { decidedAt: doc.decidedAt.toISOString() } : {}),
    ...(doc.decidedByName ? { decidedBy: doc.decidedByName } : {}),
    ...(doc.adjustmentId ? { adjustmentId: doc.adjustmentId } : {}),
    approvalRequired: policy.needsApproval,
    can: permissionsFor(doc, viewer, policy),
  };
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

async function loadCount(id: string, viewer: InventoryViewer): Promise<CountDoc> {
  if (!isValidId(id)) throw new NotFoundError("Stock count");
  const doc = await findCount(db, eq(stockCounts._id, idOf(id)));
  if (!doc || !canAccessLocation(viewer.scope, doc.locationId)) throw new NotFoundError("Stock count");
  return doc;
}

async function loadForCounting(id: string, actor: InventoryActor): Promise<CountDoc> {
  if (!hasPermission(actor.permissions, "inventory.count")) throw new AuthorizationError("You cannot count stock");
  const doc = await loadCount(id, actor);
  if (doc.status !== "counting") throw new ValidationError({ status: ["This count is no longer open for counting"] });
  return doc;
}

const CHANGED = "This count was changed by someone else. Reload it and try again.";

/**
 * Takes the sheet's row for this transaction while it is still being
 * counted: lines added and figures typed by two people then land one after
 * the other, and a count finished meanwhile is told apart. Returns false when
 * the count is no longer open.
 */
async function claimForCounting(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx
    .update(stockCounts)
    .set({ updatedAt: new Date() })
    .where(and(eq(stockCounts._id, id), eq(stockCounts.status, "counting")))
    .returning({ _id: stockCounts._id });
  return Boolean(row);
}

/** The items on the branch's other open counts, by `itemKey`, with that count's number. */
async function itemsOnOtherOpenCounts(locationId: string, exceptId?: string): Promise<Map<string, string>> {
  const open = await db
    .select({ number: stockCounts.number, productId: stockCountLines.productId, variantId: stockCountLines.variantId })
    .from(stockCountLines)
    .innerJoin(stockCounts, eq(stockCounts._id, stockCountLines.stockCountId))
    .where(
      and(
        eq(stockCounts.locationId, idOf(locationId)),
        inArray(stockCounts.status, OPEN_STATUSES),
        exceptId ? ne(stockCounts._id, exceptId) : undefined,
      ),
    )
    .orderBy(asc(stockCounts.createdAt), asc(stockCounts._id), asc(stockCountLines.position));
  const held = new Map<string, string>();
  for (const line of open) held.set(itemKey(line), line.number);
  return held;
}

/** Refuses lines whose item another open count of the branch holds (G2). */
async function refuseItemsOnOtherCounts(locationId: string, lines: readonly NewCountLine[], exceptId?: string): Promise<void> {
  if (lines.length === 0) return;
  const held = await itemsOnOtherOpenCounts(locationId, exceptId);
  if (held.size === 0) return;
  const clashes = lines.flatMap((line) => {
    const number = held.get(itemKey(line));
    return number ? [{ name: line.variantName ? `${line.productName} / ${line.variantName}` : line.productName, count: number }] : [];
  });
  if (clashes.length > 0) throw new ItemOnOpenCountError(clashes);
}

/** Writes lines onto a count after the ones it holds (in the caller's transaction). */
async function insertLines(tx: Tx, countId: string, lines: readonly NewCountLine[]): Promise<void> {
  if (lines.length === 0) return;
  const [last] = await tx
    .select({ position: sql<number>`coalesce(max(${stockCountLines.position}), -1)`.mapWith(Number) })
    .from(stockCountLines)
    .where(eq(stockCountLines.stockCountId, countId));
  const start = (last?.position ?? -1) + 1;
  await tx.insert(stockCountLines).values(lines.map((line, index) => ({ ...line, _id: newId(), stockCountId: countId, position: start + index })));
}

// ---------------------------------------------------------------------------
// Start, add items, count, scan
// ---------------------------------------------------------------------------

/** The sheet of a full count: every item the branch holds a level for (tracked, not archived), as it stands now. */
async function fullCountLines(locationId: string): Promise<NewCountLine[]> {
  const levels = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(eq(stockLevels.locationId, idOf(locationId)));
  if (levels.length > MAX_COUNT_LINES) {
    throw new ValidationError({ scope: [`This branch holds ${levels.length} items; count it in parts of up to ${MAX_COUNT_LINES}`] });
  }
  const byId = await readStockProducts(db, { ids: levels.map((level) => level.productId) });
  const lines: NewCountLine[] = [];
  for (const level of levels) {
    const product = byId.get(level.productId);
    if (!product || !productTracksStock(product) || product.status === "archived") continue;
    const variant = level.variantId ? product.variants.find((entry) => entry._id === level.variantId) : undefined;
    if (level.variantId && !variant) continue;
    lines.push({
      productId: level.productId,
      variantId: level.variantId ?? null,
      productName: product.name,
      variantName: variant ? variant.name : null,
      sku: variant?.sku || product.sku || null,
      barcode: variant?.barcode || product.barcode || null,
      expected: level.onHand,
      counted: null,
    });
  }
  return lines.sort((a, b) => `${a.productName} ${a.variantName ?? ""}`.localeCompare(`${b.productName} ${b.variantName ?? ""}`));
}

export async function startStockCount(
  input: { locationId: string; scope: StockCountScope; note?: string; requestKey?: string },
  actor: InventoryActor,
): Promise<StockCountView> {
  if (!hasPermission(actor.permissions, "inventory.count")) throw new AuthorizationError("You cannot count stock");
  assertLocationAccess(actor.scope, input.locationId);
  if (input.requestKey) {
    const existing = await findCount(db, eq(stockCounts.requestKey, input.requestKey));
    if (existing) return viewCount(await loadCount(existing._id, actor), actor);
  }
  const location = (await readLocations(db, isValidId(input.locationId) ? [input.locationId] : [])).get(idOf(input.locationId));
  if (!location) throw new ValidationError({ locationId: ["Unknown branch"] });
  if (location.stocksInventory === false) throw new ValidationError({ locationId: ["This branch does not hold stock"] });

  const lines = input.scope === "full" ? await fullCountLines(input.locationId) : [];
  await refuseItemsOnOtherCounts(input.locationId, lines);
  const number = await nextDocumentNumberFor("count", { seedFrom: { column: stockCounts.number }, locationId: input.locationId });
  const startedBy = actorOf(actor, isValidId);
  let saved: CountDoc;
  try {
    saved = await withTransaction("inventory.count.start", async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(stockCounts)
        .values({
          _id: newId(),
          number,
          locationId: location._id,
          status: "counting",
          scope: input.scope,
          note: input.note?.trim() || null,
          startedByUserId: startedBy.userId,
          startedByName: startedBy.name,
          requestKey: input.requestKey ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await insertLines(tx, row!._id, lines);
      return (await withLines(tx, [row!]))[0]!;
    });
  } catch (error) {
    if (input.requestKey && isUniqueViolation(error)) {
      const winner = await findCount(db, eq(stockCounts.requestKey, input.requestKey));
      if (winner) return viewCount(winner, actor);
    }
    throw error;
  }
  await auditCreate(actor.audit, "inventory", saved._id, { kind: "stock_count", scope: saved.scope, location: location.name, lines: saved.lines.length }, saved.number);
  return viewCount(saved, actor);
}

/** Lines for items not yet on the sheet, at what the branch holds now. */
async function newLines(locationId: string, items: ReadonlyArray<{ productId: string; variantId?: string | null }>): Promise<NewCountLine[]> {
  const resolved = await resolveStockItems(items.map((item) => ({ productId: item.productId, variantId: item.variantId })), "items");
  const productIds = resolved.map((item) => item.productId);
  const [onHand, products] = await Promise.all([onHandAt(locationId, resolved), readStockProducts(db, { ids: productIds })]);
  return resolved.map((item) => {
    const product = products.get(item.productId);
    const barcode = item.variantId ? product?.variants.find((entry) => entry._id === item.variantId)?.barcode || product?.barcode : product?.barcode;
    return {
      productId: item.productId,
      variantId: item.variantId,
      productName: item.productName,
      variantName: item.variantName ?? null,
      sku: item.sku ?? null,
      barcode: barcode || null,
      expected: onHand.get(itemKey(item)) ?? 0,
      counted: null,
    };
  });
}

export async function addCountItems(
  id: string,
  items: ReadonlyArray<{ productId: string; variantId?: string | null }>,
  actor: InventoryActor,
): Promise<StockCountView> {
  const doc = await loadForCounting(id, actor);
  const existing = new Set(doc.lines.map(itemKey));
  const fresh = items.filter((item) => !existing.has(itemKey({ productId: idOf(item.productId), variantId: item.variantId ? idOf(item.variantId) : null })));
  if (fresh.length > 0) {
    if (doc.lines.length + fresh.length > MAX_COUNT_LINES) throw new ValidationError({ items: [`A count holds up to ${MAX_COUNT_LINES} items`] });
    const lines = await newLines(doc.locationId, fresh);
    await refuseItemsOnOtherCounts(doc.locationId, lines, doc._id);
    await withTransaction("inventory.count.add", async (tx) => {
      if (!(await claimForCounting(tx, doc._id))) throw new ConflictError(CHANGED);
      // None of them may have been added meanwhile by someone else counting the same sheet.
      const onSheet = await tx
        .select({ productId: stockCountLines.productId, variantId: stockCountLines.variantId })
        .from(stockCountLines)
        .where(and(eq(stockCountLines.stockCountId, doc._id), inArray(stockCountLines.productId, [...new Set(lines.map((line) => line.productId))])));
      const taken = new Set(onSheet.map(itemKey));
      if (lines.some((line) => taken.has(itemKey(line)))) throw new ConflictError(CHANGED);
      await insertLines(tx, doc._id, lines);
    });
  }
  return viewCount(await loadCount(id, actor), actor);
}

/** What the branch holds now for these items, by `itemKey`: a line's `expected` at its first count. */
async function onHandAt(locationId: string, items: ReadonlyArray<{ productId: string }>): Promise<Map<string, number>> {
  if (items.length === 0) return new Map();
  const levels = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, idOf(locationId)), inArray(stockLevels.productId, [...new Set(items.map((item) => idOf(item.productId)))])));
  return new Map(levels.map((level) => [itemKey(level), level.onHand]));
}

async function unitDecimals(productIds: readonly string[]): Promise<Map<string, number>> {
  const products = await readStockProducts(db, { ids: productIds.filter((id) => isValidId(id)) });
  return new Map(productIds.map((id) => [id, products.get(idOf(id))?.unit?.decimals ?? 0]));
}

/**
 * Writes counted figures (null clears a line), each line on its own row so
 * two counters never overwrite each other's lines. A line counted for the
 * first time takes its `expected` from the branch now; the write keeps the
 * expected a colleague's first count already set.
 */
export async function setCountedQuantities(
  id: string,
  input: ReadonlyArray<{
    productId: string;
    variantId?: string | null;
    counted: number | null;
    /** G11: counted batch by batch (an item kept by batch); `counted` becomes their sum with `noBatch`. */
    batches?: ReadonlyArray<{ number: string; expiry?: string | null; counted: number }>;
    noBatch?: number;
  }>,
  actor: InventoryActor,
): Promise<StockCountView> {
  const doc = await loadForCounting(id, actor);
  const entries = input.map((entry) => {
    // A breakdown by batch decides the figure: `counted` becomes its sum, whatever was sent with it.
    if (!entry.batches) return { ...entry, batchCounts: undefined as StockCountBatchCount[] | undefined };
    const merged = new Map<string, { number: string; expiry: string | null; counted: number }>();
    for (const row of entry.batches) {
      const number = normalizeBatchNumber(row.number);
      if (!number) continue;
      const existing = merged.get(number);
      merged.set(number, { number, expiry: existing?.expiry ?? row.expiry ?? null, counted: roundQuantity((existing?.counted ?? 0) + row.counted) });
    }
    const batchCounts = [...merged.values()];
    const noBatch = roundQuantity(entry.noBatch ?? 0);
    return { ...entry, noBatch, batchCounts, counted: roundQuantity(batchCounts.reduce((sum, row) => sum + row.counted, 0) + noBatch) };
  });
  const lineOf = new Map(doc.lines.map((line) => [itemKey(line), line]));
  const keyOf = (entry: { productId: string; variantId?: string | null }) =>
    itemKey({ productId: idOf(entry.productId), variantId: entry.variantId ? idOf(entry.variantId) : null });
  const decimals = await unitDecimals([...new Set(entries.map((entry) => entry.productId))]);
  const firstCounts = entries.filter((entry) => {
    const line = lineOf.get(keyOf(entry));
    return entry.counted !== null && line !== undefined && line.counted === null;
  });
  // Taken before the branch is read: a movement after it is one this count's expected did not see.
  const expectedAt = new Date();
  const onHand = await onHandAt(doc.locationId, firstCounts);
  const countedBy = actorOf(actor, isValidId);

  const updates = entries.map((entry, index) => {
    const key = keyOf(entry);
    if (!lineOf.has(key)) throw new ValidationError({ [`lines.${index}`]: ["This item is not on the count; add it first"] });
    if (entry.counted !== null) {
      if (!(entry.counted === 0 || isValidQuantity(entry.counted, decimals.get(entry.productId) ?? 0))) {
        throw new ValidationError({ [`lines.${index}.counted`]: [(decimals.get(entry.productId) ?? 0) === 0 ? "Count whole units" : "Too many decimals for this unit"] });
      }
    }
    const first = firstCounts.includes(entry);
    return {
      lineId: lineOf.get(key)!._id,
      counted: entry.counted === null ? null : roundQuantity(entry.counted),
      // G11: by batch, or not (a plain count clears an earlier batch breakdown).
      batchCounts: entry.batchCounts ?? null,
      noBatchCounted: entry.batchCounts ? (entry.noBatch ?? null) : null,
      expected: first ? (onHand.get(key) ?? 0) : null,
      first,
    };
  });

  if (updates.length > 0) {
    const countedAt = new Date().toISOString();
    const values = sql.join(
      updates.map(
        (update) =>
          sql`(${update.lineId}::varchar, ${update.counted}::numeric, ${update.batchCounts === null ? null : JSON.stringify(update.batchCounts)}::jsonb,
            ${update.noBatchCounted}::numeric, ${update.first}::boolean, ${update.expected}::numeric)`,
      ),
      sql`, `,
    );
    await withTransaction("inventory.count.set", async (tx) => {
      if (!(await claimForCounting(tx, doc._id))) throw new ConflictError(CHANGED);
      // `expected` only where the line was still uncounted before this write: the old `counted`, as the
      // right-hand side of an UPDATE reads it.
      await tx.execute(sql`
        update ${stockCountLines} as l set
          counted = v.counted, batch_counts = v.batch_counts, no_batch_counted = v.no_batch_counted,
          counted_at = ${countedAt}::timestamptz, counted_by_user_id = ${countedBy.userId}, counted_by_name = ${countedBy.name},
          expected = case when v.first and l.counted is null then v.expected else l.expected end,
          expected_at = case when v.first and l.counted is null then ${expectedAt.toISOString()}::timestamptz else l.expected_at end
        from (values ${values}) as v(id, counted, batch_counts, no_batch_counted, first, expected)
        where l.id = v.id and l.stock_count_id = ${doc._id}`);
    });
  }
  return viewCount(await loadCount(id, actor), actor);
}

/**
 * One scan: the item's line goes up by `quantity` (1 by default), and an item
 * not yet on the sheet joins it. One statement on the line's row: a line
 * already counted goes up (`counted + quantity`), so scans landing at once
 * all count; the first unit of an uncounted line is a compare-and-set from
 * none, tried again when a colleague's first scan landed in between.
 */
export async function scanCountItem(
  id: string,
  input: { productId: string; variantId?: string | null; quantity?: number },
  actor: InventoryActor,
): Promise<StockCountView> {
  const quantity = input.quantity ?? 1;
  const decimals = (await unitDecimals([input.productId])).get(input.productId) ?? 0;
  if (!isValidQuantity(quantity, decimals)) throw new ValidationError({ quantity: [decimals === 0 ? "Count whole units" : "Too many decimals for this unit"] });
  const key = itemKey({ productId: idOf(input.productId), variantId: input.variantId ? idOf(input.variantId) : null });
  const countedBy = actorOf(actor, isValidId);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const doc = await loadForCounting(id, actor);
    const line = doc.lines.find((entry) => itemKey(entry) === key);
    if (!line) {
      await addCountItems(id, [{ productId: input.productId, variantId: input.variantId ?? null }], actor).catch((error) => {
        // A colleague adding it first is a race to try again; another count holding it is an answer.
        if (!(error instanceof ConflictError) || error instanceof ItemOnOpenCountError) throw error;
      });
      continue;
    }
    const counted = line.counted !== null;
    const expectedAt = new Date();
    const expected = counted ? null : ((await onHandAt(doc.locationId, [input])).get(key) ?? 0);
    // The sheet's row is held (for share) for the one statement: a finish or a cancel waits for the scan,
    // and a scan after it finds the count closed.
    const written = await db.execute<{ id: string }>(sql`
      with open as (
        select ${stockCounts._id} as id from ${stockCounts} where ${stockCounts._id} = ${doc._id} and ${stockCounts.status} = 'counting' for share
      )
      update ${stockCountLines} as l set
        counted = ${counted ? sql`l.counted + ${quantity}::numeric` : sql`${roundQuantity(quantity)}::numeric`},
        ${counted ? sql`` : sql`expected = ${expected}::numeric, expected_at = ${expectedAt.toISOString()}::timestamptz,`}
        counted_at = ${new Date().toISOString()}::timestamptz, counted_by_user_id = ${countedBy.userId}, counted_by_name = ${countedBy.name}
      from open
      where l.stock_count_id = open.id and l.id = ${line._id} and l.counted is ${counted ? sql`not null` : sql`null`}
      returning l.id`);
    if (written.rows.length === 1) return viewCount(await loadCount(id, actor), actor);
  }
  throw new ConflictError("Several people are scanning this item at once; scan it again");
}

/**
 * CRM 2 P35: one unit of an item with serial numbers, scanned by its number.
 * It must be on this branch's shelf, and is counted once: its item's line
 * goes up by one, and its history says this count found it. At the approval
 * the units not scanned are the ones written off (`writeOffUncountedSerials`).
 */
export async function scanCountSerial(id: string, serial: string, actor: InventoryActor): Promise<StockCountView> {
  const doc = await loadForCounting(id, actor);
  const unit = await countSerialItem({ serial, locationId: doc.locationId });
  if (await countedSerial(unit.serialId, doc._id)) throw new ConflictError(`Serial ${unit.serial} is counted already`, { reason: "SERIAL_COUNTED" });
  const view = await scanCountItem(id, { productId: unit.productId, variantId: unit.variantId }, actor);
  await recordCountedSerial({ serialId: unit.serialId, countId: doc._id, locationId: doc.locationId, userId: actor.userId });
  return view;
}

// ---------------------------------------------------------------------------
// Finish, approve, cancel
// ---------------------------------------------------------------------------

/**
 * Counted lines another count corrected after they were counted here, by
 * `itemKey`, with that count's number: applying their variance as well would
 * correct the shelf twice (two sheets found Rice 2 short → 4 off). Only a
 * sheet that slipped past the one-open-count rule has any. A line counted
 * before G2's fix has no `expectedAt`; its `countedAt` stands in.
 */
async function supersededLines(doc: CountDoc, tx: Tx): Promise<Map<string, string>> {
  const since = new Map<string, Date>();
  for (const line of doc.lines) {
    const at = line.expectedAt ?? line.countedAt;
    if (line.counted !== null && at) since.set(itemKey(line), at);
  }
  if (since.size === 0) return new Map();
  const earliest = new Date(Math.min(...[...since.values()].map((date) => date.getTime())));
  const corrections = await tx
    .select({ productId: stockMovements.productId, variantId: stockMovements.variantId, at: stockMovements.at, sourceId: stockMovements.sourceId })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.locationId, doc.locationId),
        eq(stockMovements.kind, "count"),
        inArray(stockMovements.productId, [...new Set(doc.lines.map((line) => line.productId))]),
        gt(stockMovements.at, earliest),
      ),
    );

  // A count's movement names the adjustment it wrote; that adjustment names the count.
  const byItem = new Map<string, string>();
  for (const movement of corrections) {
    const key = itemKey(movement);
    const counted = since.get(key);
    if (counted && movement.at > counted && movement.sourceId) byItem.set(key, movement.sourceId);
  }
  if (byItem.size === 0) return byItem;
  const adjustments = await tx
    .select({ _id: stockAdjustments._id, number: stockAdjustments.number, sourceNumber: stockAdjustments.sourceNumber })
    .from(stockAdjustments)
    .where(inArray(stockAdjustments._id, [...new Set(byItem.values())]));
  const countOf = new Map(adjustments.map((adjustment) => [adjustment._id, adjustment.sourceNumber ?? adjustment.number]));
  return new Map([...byItem].map(([key, adjustmentId]) => [key, countOf.get(adjustmentId) ?? ""]));
}

/**
 * G11: lines counted batch by batch also set each batch to what was found:
 * every batch the branch holds of the item moves by found − held now (one not
 * found is 0), a batch number it does not hold yet comes in. The line's own
 * change (counted − expected) is unchanged; what the batches do not add up to
 * is units of "no batch". A line whose total was right but whose batches were
 * not (two batches mixed up) moves too.
 */
async function withBatchMoves(
  doc: CountDoc,
  changes: Array<{ productId: string; variantId: string | null; qtyChange: number }>,
  superseded: ReadonlyMap<string, string>,
  tx: Tx,
): Promise<Array<{ productId: string; variantId: string | null; qtyChange: number; batchMoves?: Array<{ number: string; expiry: string | null; qty: number }> }>> {
  const byBatch = doc.lines.filter((line) => line.batchCounts && line.counted !== null && !superseded.has(itemKey(line)));
  if (byBatch.length === 0) return changes;
  const held = await tx
    .select({ productId: stockBatches.productId, variantId: stockBatches.variantId, number: stockBatches.number, expiry: stockBatches.expiry, onHand: stockBatches.onHand })
    .from(stockBatches)
    .where(and(eq(stockBatches.locationId, doc.locationId), inArray(stockBatches.productId, byBatch.map((line) => line.productId))));
  const result = new Map(changes.map((change) => [itemKey(change), { ...change } as Awaited<ReturnType<typeof withBatchMoves>>[number]]));
  for (const line of byBatch) {
    const key = itemKey(line);
    const found = new Map((line.batchCounts ?? []).map((row) => [row.number, row]));
    const moves: Array<{ number: string; expiry: string | null; qty: number }> = [];
    for (const batch of held.filter((row) => itemKey(row) === key)) {
      const qty = roundQuantity((found.get(batch.number)?.counted ?? 0) - batch.onHand);
      if (qty !== 0) moves.push({ number: batch.number, expiry: batch.expiry ?? null, qty });
      found.delete(batch.number);
    }
    for (const row of found.values()) if (row.counted > 0) moves.push({ number: row.number, expiry: row.expiry ?? null, qty: roundQuantity(row.counted) });
    if (moves.length === 0) continue;
    const change = result.get(key) ?? { productId: line.productId, variantId: line.variantId ?? null, qtyChange: 0 };
    result.set(key, { ...change, batchMoves: moves });
  }
  return [...result.values()];
}

/** Applies a count: one `count` adjustment for every counted line that differs, in the transaction that approves it. */
async function applyCount(doc: CountDoc, from: StockCountStatus, actor: InventoryActor): Promise<CountDoc> {
  const who = actorOf(actor, isValidId);
  const outcome = await inStockTransaction("inventory.count.approve", async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(stockCounts)
      .set({
        status: "approved",
        decidedAt: now,
        decidedByUserId: who.userId,
        decidedByName: who.name,
        ...(from === "counting" ? { submittedAt: now, submittedByUserId: who.userId, submittedByName: who.name } : {}),
      })
      .where(and(eq(stockCounts._id, doc._id), eq(stockCounts.status, from)))
      .returning();
    if (!row) throw new ConflictError(CHANGED);
    const claimed = (await withLines(tx, [row]))[0]!;

    const superseded = await supersededLines(claimed, tx);
    const changes = await withBatchMoves(
      claimed,
      countAdjustmentLines(claimed.lines).filter((change) => !superseded.has(itemKey(change))),
      superseded,
      tx,
    );
    const recorded =
      changes.length > 0
        ? await recordAppliedAdjustment(
            {
              locationId: claimed.locationId,
              reason: "count",
              movementKind: "count",
              note: claimed.number,
              lines: changes,
              source: { kind: "stock_count", id: claimed._id, number: claimed.number },
              actor: { userId: actor.userId, name: actor.name },
            },
            tx,
          )
        : null;
    // CRM 2 P35: the units with serial numbers the count did not find are written off.
    await writeOffUncountedSerials(tx, { countId: claimed._id, locationId: claimed.locationId, changes, userId: actor.userId });

    // The lines left out say which count corrected them, so the sheet reads right after the approval.
    const left = claimed.lines.filter((line) => superseded.has(itemKey(line)));
    if (!recorded && left.length === 0) return { saved: claimed, ledger: null, superseded };
    if (left.length > 0) {
      const values = sql.join(left.map((line) => sql`(${line._id}::varchar, ${superseded.get(itemKey(line)) ?? ""}::varchar)`), sql`, `);
      await tx.execute(sql`
        update ${stockCountLines} as l set superseded_by = v.superseded_by
        from (values ${values}) as v(id, superseded_by) where l.id = v.id`);
    }
    const [updated] = await tx
      .update(stockCounts)
      .set(recorded ? { adjustmentId: recorded.adjustment._id } : { updatedAt: new Date() })
      .where(eq(stockCounts._id, claimed._id))
      .returning();
    const saved = (await withLines(tx, [updated ?? row]))[0]!;
    return { saved, ledger: recorded?.ledger ?? null, superseded };
  });
  await outcome.ledger?.afterCommit();
  // accounting: stock_count
  await postStockCountSafely(outcome.saved._id);
  await audit(actor.audit, {
    action: "APPROVAL",
    resource: "inventory",
    resourceId: outcome.saved._id,
    resourceName: outcome.saved.number,
    changes: {
      summary: `Approved stock count ${outcome.saved.number}${
        outcome.superseded.size > 0 ? `; ${outcome.superseded.size} line(s) not applied, corrected since by ${[...new Set(outcome.superseded.values())].join(", ")}` : ""
      }`,
      after: { ...summarizeCount(outcome.saved.lines), ...(outcome.superseded.size > 0 ? { notApplied: outcome.superseded.size } : {}) },
    },
  });
  return outcome.saved;
}

/** Moves a count from one status to another, claimed so two requests cannot both do it. Null when it had moved on. */
async function claimStatus(id: string, from: StockCountStatus, set: Partial<typeof stockCounts.$inferInsert>): Promise<CountDoc | null> {
  const [row] = await db
    .update(stockCounts)
    .set(set)
    .where(and(eq(stockCounts._id, id), eq(stockCounts.status, from)))
    .returning();
  return row ? ((await withLines(db, [row]))[0] ?? null) : null;
}

/**
 * Finishes counting: the count is applied at once, unless Settings →
 * Inventory asks for approval and the counter cannot give it — then it waits
 * as `submitted`. With "Another person approves" on, an approver's own count
 * waits for someone else too.
 */
export async function finishStockCount(id: string, actor: InventoryActor): Promise<StockCountView> {
  const doc = await loadForCounting(id, actor);
  if (summarizeCount(doc.lines).countedLines === 0) throw new ValidationError({ lines: ["Count at least one item before finishing"] });
  const policy = await countPolicy();
  if (!policy.needsApproval || (hasPermission(actor.permissions, "inventory.approve") && !policy.separate)) {
    return viewCount(await applyCount(doc, "counting", actor), actor);
  }
  const who = actorOf(actor, isValidId);
  const saved = await claimStatus(doc._id, "counting", { status: "submitted", submittedAt: new Date(), submittedByUserId: who.userId, submittedByName: who.name });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, { action: "STATUS_CHANGE", resource: "inventory", resourceId: id, resourceName: saved.number, changes: { summary: `Submitted stock count ${saved.number} for approval` } });
  return viewCount(saved, actor);
}

export async function approveStockCount(id: string, actor: InventoryActor): Promise<StockCountView> {
  const doc = await loadCount(id, actor);
  if (doc.status !== "submitted") throw new ValidationError({ status: ["Only a submitted count waits for approval"] });
  const policy = await countPolicy();
  const allowed = policy.needsApproval ? hasPermission(actor.permissions, "inventory.approve") : hasPermission(actor.permissions, ["inventory.count", "inventory.approve"]);
  if (!allowed) throw new AuthorizationError("You cannot approve stock counts");
  if (policy.needsApproval && policy.separate && finishedBy(doc, actor)) {
    throw new AuthorizationError("Another approver decides this count: you finished it, and Settings → Inventory asks for another person to approve");
  }
  return viewCount(await applyCount(doc, "submitted", actor), actor);
}

export async function cancelStockCount(id: string, actor: InventoryActor): Promise<StockCountView> {
  if (!hasPermission(actor.permissions, ["inventory.count", "inventory.approve"])) throw new AuthorizationError("You cannot cancel stock counts");
  const doc = await loadCount(id, actor);
  if (doc.status !== "counting" && doc.status !== "submitted") throw new ValidationError({ status: [`A ${doc.status} count cannot be cancelled`] });
  // A count waiting for approval holds what the shelf was found to be short: only an approver drops it.
  if (doc.status === "submitted" && !hasPermission(actor.permissions, "inventory.approve") && (await countPolicy()).separate) {
    throw new AuthorizationError("A count waiting for approval is cancelled by an approver");
  }
  const who = actorOf(actor, isValidId);
  const now = new Date();
  const saved = await claimStatus(doc._id, doc.status, { status: "cancelled", cancelledAt: now, decidedByUserId: who.userId, decidedByName: who.name, decidedAt: now });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, { action: "STATUS_CHANGE", resource: "inventory", resourceId: id, resourceName: saved.number, changes: { summary: `Cancelled stock count ${saved.number}` } });
  return viewCount(saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getStockCount(id: string, viewer: InventoryViewer): Promise<StockCountView> {
  return viewCount(await loadCount(id, viewer), viewer);
}

export async function listStockCounts(
  query: {
    page: number;
    limit: number;
    status?: string;
    location?: string;
    search?: string;
    date?: string;
    sortBy?: "number" | "createdAt";
    sortOrder?: "asc" | "desc";
  },
  viewer: InventoryViewer,
): Promise<ListResult<StockCountListRow>> {
  if (query.location && !canAccessLocation(viewer.scope, query.location)) return listResult([], query.page, query.limit, 0);
  const where = and(
    inScope(viewer.scope, stockCounts.locationId),
    query.location ? eq(stockCounts.locationId, idOf(query.location)) : undefined,
    query.status && query.status !== "all" ? eq(stockCounts.status, query.status as StockCountStatus) : undefined,
    query.search ? ilike(stockCounts.number, likeContains(query.search)) : undefined,
    withinWindow(stockCounts.createdAt, await inventoryDateWindow(query.date)),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(stockCounts)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(stockCounts.number), createdAt: stockCounts.createdAt },
          [desc(stockCounts.createdAt), desc(stockCounts._id)],
        ),
      )
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ count: count() }).from(stockCounts).where(where),
  ]);
  const lines = rows.length
    ? await db
        .select({ stockCountId: stockCountLines.stockCountId, expected: stockCountLines.expected, counted: stockCountLines.counted })
        .from(stockCountLines)
        .where(inArray(stockCountLines.stockCountId, rows.map((row) => row._id)))
    : [];
  const linesOf = new Map<string, Array<{ expected: number; counted: number | null }>>();
  for (const line of lines) linesOf.set(line.stockCountId, [...(linesOf.get(line.stockCountId) ?? []), line]);
  const names = await locationNames(rows.map((row) => row.locationId));
  return listResult(
    rows.map((doc) => ({
      id: doc._id,
      number: doc.number,
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      status: doc.status,
      scope: doc.scope,
      summary: summarizeCount(linesOf.get(doc._id) ?? []),
      ...(doc.startedByName ? { startedBy: doc.startedByName } : {}),
      createdAt: doc.createdAt.toISOString(),
    })),
    query.page,
    query.limit,
    total?.count ?? 0,
  );
}
