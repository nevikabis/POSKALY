import "server-only";

import { and, asc, count, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { postStockAdjustmentSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { assertLocationAccess, canAccessLocation } from "@/lib/access/scope";
import { audit, auditCreate } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import {
  isAdjustmentReason,
  isManualAdjustmentReason,
  reasonAllowsQuantity,
  type AdjustmentReason,
  type AdjustmentSourceKind,
  type AdjustmentStatus,
} from "@/lib/inventory/adjustment-reasons";
import { canApproveStock, type InventoryActor, type InventoryViewer } from "@/lib/inventory/inventory-actor";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import type { AdjustmentListQuery, CreateAdjustmentInput } from "@/lib/inventory/inventory-schemas";
import { resolveStockItems } from "@/lib/inventory/stock-items";
import { batchDatesProblem, batchNumberOf, settleBatchDates } from "@/lib/inventory/batch-number";
import { actorOf, idOf, inScope, itemKey, locationNames, readLocations, readStockProducts, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { applyStockMovementsInSlices } from "@/lib/inventory/stock-ledger";
import { adjustSerials, type ItemSerials } from "@/lib/inventory/serials";
import { isKnownCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { AppliedStockLine, StockLedgerResult } from "@/lib/inventory/stock-types";
import { db } from "@/lib/pg/client";
import { stockAdjustmentLines, stockAdjustments, stockLevels, type StockBatchPortion } from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { resolveItemCost } from "@/lib/products/item-cost";
import { notifyAdjustmentPending } from "@/lib/notifications/instant-events";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Stock adjustments: a reason, the lines, and — when Settings → Inventory
 * asks for it — an approval, over the ledger.
 *
 * Every figure that moves goes through `applyStockMovements` under the key
 * `adjustment:<document id>`, in the same transaction as the document turning
 * `applied`, so a replay of the request, a retry of the transaction or a
 * double click can never move stock twice. A line is a signed change, not a
 * new total: a sale that landed since the screen loaded is kept.
 *
 * The same document records the adjustments other flows make — a stock
 * count's variance, the units a transfer receiver rejected — through
 * `recordAppliedAdjustment`.
 *
 * On PostgreSQL a document is a `stock_adjustments` row and its
 * `stock_adjustment_lines` rows, in `position` order; both are written in one
 * transaction, as the one Mongo document was written at once.
 */

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

type AdjustmentRow = typeof stockAdjustments.$inferSelect;
type AdjustmentLineRow = typeof stockAdjustmentLines.$inferSelect;

/** One adjustment as the service works with it: the row and its lines, in order. */
export interface AdjustmentDoc extends AdjustmentRow {
  lines: AdjustmentLineRow[];
}

/** The documents with these ids, their lines attached, in the order given. */
async function withLines(executor: Executor, rows: readonly AdjustmentRow[]): Promise<AdjustmentDoc[]> {
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(stockAdjustmentLines)
    .where(inArray(stockAdjustmentLines.stockAdjustmentId, rows.map((row) => row._id)))
    .orderBy(asc(stockAdjustmentLines.stockAdjustmentId), asc(stockAdjustmentLines.position));
  const byDoc = new Map<string, AdjustmentLineRow[]>();
  for (const line of lines) byDoc.set(line.stockAdjustmentId, [...(byDoc.get(line.stockAdjustmentId) ?? []), line]);
  return rows.map((row) => ({ ...row, lines: byDoc.get(row._id) ?? [] }));
}

async function findAdjustment(executor: Executor, where: ReturnType<typeof eq>): Promise<AdjustmentDoc | null> {
  const [row] = await executor.select().from(stockAdjustments).where(where).limit(1);
  if (!row) return null;
  const [doc] = await withLines(executor, [row]);
  return doc ?? null;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface AdjustmentLineView {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  qtyChange: number;
  qtyBefore?: number;
  qtyAfter?: number;
  /** Only with `products.view_cost`. */
  unitCost?: number | null;
  /** G11: the batch the line named. */
  batchNumber?: string;
  expiryDate?: string | null;
  /** The day the batch was made (MFG), when the line named one. */
  manufacturedDate?: string;
}

export interface AdjustmentView {
  id: string;
  number: string;
  locationId: string;
  locationName: string;
  reason: AdjustmentReason;
  note?: string;
  status: AdjustmentStatus;
  movementKind: "adjustment" | "count";
  lines: AdjustmentLineView[];
  totalQtyChange: number;
  /** Only with `products.view_cost`. */
  totalValueChange?: number;
  source?: { kind: AdjustmentSourceKind; id?: string; number?: string };
  requestedBy: { id?: string; name?: string };
  decidedBy?: { id?: string; name?: string };
  decidedAt?: string;
  decisionNote?: string;
  appliedAt?: string;
  createdAt: string;
  /** The viewer may approve or reject it right now. */
  canDecide: boolean;
}

/** Settings → Inventory "Another person approves" (G6): nobody decides an adjustment they raised. */
async function separateApprover(): Promise<boolean> {
  return normalizeInventorySettings((await getSettingsLean()).inventory).separateApprover;
}

function raisedBy(doc: Pick<AdjustmentRow, "requestedByUserId">, viewer: Pick<InventoryViewer, "userId">): boolean {
  return Boolean(doc.requestedByUserId) && doc.requestedByUserId === idOf(viewer.userId);
}

function toView(doc: AdjustmentDoc, locationName: string, viewer: InventoryViewer, separate = false): AdjustmentView {
  const costs = viewer.canViewCost;
  return {
    id: doc._id,
    number: doc.number,
    locationId: doc.locationId,
    locationName,
    reason: doc.reason,
    ...(doc.note ? { note: doc.note } : {}),
    status: doc.status,
    movementKind: doc.movementKind,
    lines: doc.lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId ?? null,
      productName: line.productName,
      ...(line.variantName ? { variantName: line.variantName } : {}),
      ...(line.sku ? { sku: line.sku } : {}),
      qtyChange: line.qtyChange,
      ...(line.qtyBefore !== null ? { qtyBefore: line.qtyBefore } : {}),
      ...(line.qtyAfter !== null ? { qtyAfter: line.qtyAfter } : {}),
      ...(costs && line.unitCost !== null ? { unitCost: line.unitCost } : {}),
      ...(line.batchNumber
        ? { batchNumber: line.batchNumber, expiryDate: line.expiryDate ?? null, ...(line.manufacturedDate ? { manufacturedDate: line.manufacturedDate } : {}) }
        : {}),
    })),
    totalQtyChange: doc.totalQtyChange,
    ...(costs && doc.totalValueChange !== null ? { totalValueChange: doc.totalValueChange } : {}),
    ...(doc.sourceKind
      ? {
          source: {
            kind: doc.sourceKind,
            ...(doc.sourceId ? { id: doc.sourceId } : {}),
            ...(doc.sourceNumber ? { number: doc.sourceNumber } : {}),
          },
        }
      : {}),
    requestedBy: { ...(doc.requestedByUserId ? { id: doc.requestedByUserId } : {}), name: doc.requestedByName ?? undefined },
    ...(doc.decidedByUserId || doc.decidedByName
      ? { decidedBy: { ...(doc.decidedByUserId ? { id: doc.decidedByUserId } : {}), name: doc.decidedByName ?? undefined } }
      : {}),
    ...(doc.decidedAt ? { decidedAt: doc.decidedAt.toISOString() } : {}),
    ...(doc.decisionNote ? { decisionNote: doc.decisionNote } : {}),
    ...(doc.appliedAt ? { appliedAt: doc.appliedAt.toISOString() } : {}),
    createdAt: doc.createdAt.toISOString(),
    canDecide:
      doc.status === "pending" &&
      canApproveStock(viewer) &&
      canAccessLocation(viewer.scope, doc.locationId) &&
      !(separate && raisedBy(doc, viewer)),
  };
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

interface LineRequest {
  productId: string;
  variantId?: string | null;
  qtyChange: number;
  batchNumber?: string;
  expiryDate?: string | null;
  manufacturedDate?: string | null;
  /** G11: a count's per-batch moves (signed); `qtyChange` may then be 0 (batches swapped). */
  batchMoves?: Array<{ number: string; expiry: string | null; qty: number }>;
}

type LineSnapshot = Pick<
  AdjustmentLineRow,
  "productId" | "variantId" | "productName" | "variantName" | "sku" | "qtyChange" | "batchNumber" | "expiryDate" | "manufacturedDate" | "batchMoves"
>;

/** Checks the lines against the catalogue (lib/inventory/stock-items.ts) and snapshots their names. */
async function snapshotLines(lines: readonly LineRequest[], executor: Executor = db): Promise<LineSnapshot[]> {
  const items = await resolveStockItems(
    lines.map((line) => ({ productId: line.productId, variantId: line.variantId, ...(line.qtyChange !== 0 ? { quantity: line.qtyChange } : {}) })),
    "lines",
    executor,
  );
  // A made day alone gives the expiry through the item's shelf life.
  const dated = [...new Set(lines.filter((line) => line.manufacturedDate && !line.expiryDate).map((line) => line.productId))];
  const shelfLives = dated.length > 0 ? await readStockProducts(executor, { ids: dated }) : new Map<string, { shelfLifeDays: number | null }>();
  return items.map((item, index) => {
    const line = lines[index]!;
    const dates = settleBatchDates({ expiry: line.expiryDate, manufactured: line.manufacturedDate }, shelfLives.get(item.productId)?.shelfLifeDays);
    const problem = batchDatesProblem(dates);
    if (problem) throw new ValidationError({ [`lines.${index}.manufacturedDate`]: [problem] });
    // G11: an expiry alone names the batch after its day.
    const batchNumber = batchNumberOf(line.batchNumber, dates.expiry);
    return {
      productId: item.productId,
      variantId: item.variantId,
      productName: item.productName,
      variantName: item.variantName ?? null,
      sku: item.sku ?? null,
      qtyChange: roundQuantity(line.qtyChange),
      batchNumber: batchNumber || null,
      expiryDate: batchNumber ? dates.expiry : null,
      manufacturedDate: batchNumber ? dates.manufactured : null,
      batchMoves: line.batchMoves && line.batchMoves.length > 0 ? (line.batchMoves satisfies StockBatchPortion[]) : null,
    };
  });
}

/** Writes a new document and its lines (in the caller's transaction). */
async function insertAdjustment(
  tx: Tx,
  values: Omit<typeof stockAdjustments.$inferInsert, "createdAt" | "updatedAt">,
  lines: readonly LineSnapshot[],
): Promise<AdjustmentDoc> {
  const now = new Date();
  const [row] = await tx
    .insert(stockAdjustments)
    .values({ ...values, createdAt: now, updatedAt: now })
    .returning();
  const inserted = lines.length
    ? await tx
        .insert(stockAdjustmentLines)
        .values(lines.map((line, position) => ({ _id: newId(), stockAdjustmentId: row!._id, position, ...line })))
        .returning()
    : [];
  return { ...row!, lines: inserted.sort((a, b) => a.position - b.position) };
}

/**
 * What a unit that arrives by adjustment is worth when the branch has no known
 * cost yet: the variant's or the product's own cost (`resolveItemCost`), so
 * stock typed into the inventory list is valued from the first unit. Where the
 * branch already has an average, the arriving unit takes that and the average
 * does not move (the ledger's rule for an inbound line without a cost).
 */
async function inboundCostFallbacks(doc: Pick<AdjustmentDoc, "locationId" | "lines">, tx: Tx): Promise<Map<string, number>> {
  const inbound = doc.lines.filter((line) => line.qtyChange > 0);
  const costs = new Map<string, number>();
  if (inbound.length === 0) return costs;

  const productIds = [...new Set(inbound.map((line) => line.productId))];
  const levels = await tx
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, avgCost: stockLevels.avgCost })
    .from(stockLevels)
    .where(and(inArray(stockLevels.productId, productIds), eq(stockLevels.locationId, doc.locationId)));
  const products = await readStockProducts(tx, { ids: productIds });
  const known = new Set(levels.filter((level) => isKnownCost(level.avgCost)).map(itemKey));
  for (const line of inbound) {
    const key = itemKey(line);
    if (known.has(key)) continue;
    const cost = resolveItemCost({ product: products.get(line.productId), variantId: line.variantId });
    if (cost !== undefined) costs.set(key, cost);
  }
  return costs;
}

/** The ledger lines of a document. */
function ledgerLines(doc: Pick<AdjustmentDoc, "locationId" | "movementKind" | "lines" | "reason" | "note">, costs: ReadonlyMap<string, number>) {
  const reason = [doc.reason, doc.note].filter(Boolean).join(": ");
  return doc.lines.flatMap((line) => {
    const base = {
      productId: line.productId,
      variantId: line.variantId ?? null,
      locationId: doc.locationId,
      kind: doc.movementKind,
      ...(costs.has(itemKey(line)) ? { unitCost: costs.get(itemKey(line)) } : {}),
      reason,
      // A count corrects the shelf to what was found, and a transfer's rejected units are written off the
      // moment they land: neither is turned away by the negative-stock policy (a branch the till took below
      // zero could otherwise never record damaged goods arriving).
      ...(doc.movementKind === "count" || doc.reason === "transfer_rejected" ? { allowOversell: true } : {}),
    };
    const ref = `${line.productId}${line.variantId ? `-${line.variantId}` : ""}`;
    // G11: a count of an item kept by batch: the batches found short go out (and "no batch" units, if
    // fewer were found), the batches found over come in (and "no batch" units, if more).
    if (line.batchMoves && line.batchMoves.length > 0) {
      const named = roundQuantity(line.batchMoves.reduce((sum, move) => sum + move.qty, 0));
      const unbatched = roundQuantity(line.qtyChange - named);
      const out = line.batchMoves.filter((move) => move.qty < 0).map((move) => ({ number: move.number, expiry: move.expiry, qty: -move.qty }));
      const into = line.batchMoves.filter((move) => move.qty > 0);
      const outQty = roundQuantity(out.reduce((sum, move) => sum + move.qty, 0) + Math.max(0, -unbatched));
      const inQty = roundQuantity(into.reduce((sum, move) => sum + move.qty, 0) + Math.max(0, unbatched));
      return [
        ...(outQty > 0 ? [{ ...base, qty: -outQty, ref: `${ref}-out`, ...(out.length > 0 ? { batches: out } : {}), batchesOnly: true }] : []),
        ...(inQty > 0 ? [{ ...base, qty: inQty, ref: `${ref}-in`, ...(into.length > 0 ? { batches: into } : {}) }] : []),
      ];
    }
    return [
      {
        ...base,
        qty: line.qtyChange,
        ref,
        // G11: the batch the line names (out of it first, or into it).
        ...(line.batchNumber
          ? { batches: [{ number: line.batchNumber, expiry: line.expiryDate ?? null, manufactured: line.manufacturedDate ?? null, qty: Math.abs(line.qtyChange) }] }
          : {}),
      },
    ];
  });
}

/** What the ledger answered, written onto the document's lines. */
function withLedgerAnswers(lines: readonly AdjustmentLineRow[], result: StockLedgerResult) {
  // An item's answers in the call's order: one, or (G11, a count by batch) an outflow then an inflow.
  const answers = new Map<string, AppliedStockLine[]>();
  for (const line of [...result.lines].sort((a, b) => a.index - b.index)) {
    const key = itemKey(line);
    answers.set(key, [...(answers.get(key) ?? []), line]);
  }
  let value = 0;
  let valued = false;
  const next = lines.map((line) => {
    const mine = answers.get(itemKey(line));
    if (!mine || mine.length === 0) return { ...line };
    for (const answer of mine) {
      if (answer.unitCost !== undefined) {
        value += answer.qty * answer.unitCost;
        valued = true;
      }
    }
    const first = mine[0]!;
    const last = mine[mine.length - 1]!;
    const cost = mine.find((answer) => answer.unitCost !== undefined)?.unitCost;
    return {
      ...line,
      qtyBefore: roundQuantity(first.qtyAfter - first.qty),
      qtyAfter: last.qtyAfter,
      ...(cost !== undefined ? { unitCost: cost } : {}),
    };
  });
  return { lines: next, totalValueChange: valued ? Math.round(value * 1e6) / 1e6 : undefined };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

async function requireStockingLocation(locationId: string) {
  const location = (await readLocations(db, isValidId(locationId) ? [locationId] : [])).get(idOf(locationId));
  if (!location) throw new ValidationError({ locationId: ["Unknown branch"] });
  if (location.stocksInventory === false) throw new ValidationError({ locationId: ["This branch does not hold stock"] });
  return location;
}

async function pendingAlert(doc: AdjustmentDoc, locationName: string) {
  await notifyAdjustmentPending({ id: doc._id, number: doc.number, locationId: doc.locationId, locationName });
}

const byRequestKey = (key: string) => eq(stockAdjustments.requestKey, key);

/**
 * A manual adjustment (the Adjustments form, or a save on the inventory list).
 * Applied at once, unless Settings → Inventory asks for approval and the actor
 * cannot give it: then it waits as `pending` and moves nothing.
 *
 * `requestKey` makes a retried request return the document it made the first
 * time.
 */
export async function createStockAdjustment(
  input: CreateAdjustmentInput & { requestKey?: string },
  actor: InventoryActor,
): Promise<AdjustmentView> {
  assertLocationAccess(actor.scope, input.locationId);
  if (!isManualAdjustmentReason(input.reason)) throw new ValidationError({ reason: ["Unknown reason"] });
  for (const [index, line] of input.lines.entries()) {
    if (!reasonAllowsQuantity(input.reason, line.qtyChange)) {
      throw new ValidationError({
        [`lines.${index}.qtyChange`]: [line.qtyChange > 0 ? "This reason takes stock out, not in" : "This reason brings stock in, not out"],
      });
    }
  }

  if (input.requestKey) {
    const existing = await findAdjustment(db, byRequestKey(input.requestKey));
    if (existing) {
      if (!canAccessLocation(actor.scope, existing.locationId)) throw new NotFoundError("Adjustment");
      return toView(existing, (await locationNames([existing.locationId])).get(existing.locationId) ?? "", actor);
    }
  }

  const location = await requireStockingLocation(input.locationId);
  const lines = await snapshotLines(input.lines);
  const inventory = normalizeInventorySettings((await getSettingsLean()).inventory);
  // With "Another person approves" on, an approver's own adjustment waits for someone else too.
  const waits = inventory.adjustmentApproval && (!canApproveStock(actor) || inventory.separateApprover);
  const number = await nextDocumentNumberFor("adjustment", { seedFrom: { column: stockAdjustments.number }, locationId: input.locationId });

  const requestedBy = actorOf(actor, isValidId);
  const base = {
    _id: newId(),
    number,
    locationId: location._id,
    reason: input.reason,
    note: input.note?.trim() || null,
    movementKind: "adjustment" as const,
    totalQtyChange: roundQuantity(lines.reduce((sum, line) => sum + line.qtyChange, 0)),
    sourceKind: input.origin,
    requestedByUserId: requestedBy.userId,
    requestedByName: requestedBy.name,
    requestKey: input.requestKey ?? null,
  };

  let saved: AdjustmentDoc;
  let ledger: StockLedgerResult | null = null;
  try {
    if (waits) {
      saved = await withTransaction("inventory.adjustment.pending", (tx) => insertAdjustment(tx, { ...base, status: "pending" }, lines));
    } else {
      ({ saved, ledger } = await inStockTransaction("inventory.adjustment", async (tx) => {
        const created = await insertAdjustment(tx, { ...base, status: "applied", appliedAt: new Date() }, lines);
        const applied = await applyDocument(created, actor, tx);
        // CRM 2 P35: the units with serial numbers the lines name.
        await adjustDocumentSerials(tx, created, input.lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, serials: line.serials ?? [] })), actor);
        return applied;
      }));
    }
  } catch (error) {
    if (input.requestKey && isUniqueViolation(error)) {
      const winner = await findAdjustment(db, byRequestKey(input.requestKey));
      if (winner) return toView(winner, location.name, actor);
    }
    throw error;
  }

  await ledger?.afterCommit();
  // accounting: stock_adjustment
  if (saved.status === "applied") await postStockAdjustmentSafely(saved._id);
  await auditCreate(
    actor.audit,
    "inventory",
    saved._id,
    { kind: "stock_adjustment", status: saved.status, reason: saved.reason, location: location.name, lines: saved.lines.length, qty: saved.totalQtyChange },
    saved.number,
  );
  if (waits) await pendingAlert(saved, location.name);
  return toView(saved, location.name, actor, inventory.separateApprover);
}

/**
 * Moves the document's stock through the ledger inside `tx` and writes the
 * answers back. A count's variance may hold more lines than one ledger call:
 * they go in slices, in this same transaction (G1).
 */
async function applyDocument(
  doc: AdjustmentDoc,
  actor: { userId?: string; name?: string },
  tx: Tx,
): Promise<{ saved: AdjustmentDoc; ledger: StockLedgerResult }> {
  const ledger = await applyStockMovementsInSlices(ledgerLines(doc, await inboundCostFallbacks(doc, tx)), {
    key: `adjustment:${doc._id}`,
    actor: { userId: actor.userId, name: actor.name },
    source: { kind: doc.movementKind === "count" ? "stock_count" : "stock_adjustment", id: doc._id, number: doc.number },
    tx,
  });
  const { lines, totalValueChange } = withLedgerAnswers(doc.lines, ledger);
  // The lines the ledger answered for (a line it skipped keeps its empty figures).
  const answered = lines.filter((line) => line.qtyAfter !== null);
  if (answered.length > 0) {
    const values = sql.join(
      answered.map((line) => sql`(${line._id}::varchar, ${line.qtyBefore}::numeric, ${line.qtyAfter}::numeric, ${line.unitCost}::numeric)`),
      sql`, `,
    );
    await tx.execute(sql`
      update ${stockAdjustmentLines} as l set qty_before = v.qty_before, qty_after = v.qty_after, unit_cost = v.unit_cost
      from (values ${values}) as v(id, qty_before, qty_after, unit_cost)
      where l.id = v.id`);
  }
  const [row] = await tx
    .update(stockAdjustments)
    .set({ ...(totalValueChange !== undefined ? { totalValueChange } : {}), updatedAt: new Date() })
    .where(eq(stockAdjustments._id, doc._id))
    .returning();
  return { saved: { ...(row ?? doc), lines }, ledger };
}

/**
 * CRM 2 P35: a manual adjustment's units of items with serial numbers, named
 * when its stock moves (at once, or at the approval): the ones going out are
 * written off, the ones coming in go on the shelf.
 */
async function adjustDocumentSerials(tx: Tx, doc: AdjustmentDoc, serials: ItemSerials | undefined, actor: { userId?: string }): Promise<void> {
  await adjustSerials(tx, { adjustmentId: doc._id, locationId: doc.locationId, lines: doc.lines, serials, reason: doc.reason, userId: actor.userId });
}

// ---------------------------------------------------------------------------
// Adjustments other flows make (a count's variance, a transfer's rejected units)
// ---------------------------------------------------------------------------

export interface RecordedAdjustmentInput {
  locationId: string;
  // BT port wave 4: any reason (a warranty claim writes its faulty unit off as damaged, posmic CG-44).
  reason: AdjustmentReason;
  movementKind: "adjustment" | "count";
  note?: string;
  lines: LineRequest[];
  source: { kind: AdjustmentSourceKind; id: string; number?: string };
  actor: { userId?: string; name?: string };
}

/**
 * Writes an already-decided adjustment as `applied`, inside the caller's
 * transaction (a stock count approving, a transfer receiving). The ledger key
 * is derived from the source document, so the caller's own replay protection
 * carries through. Call `ledger.afterCommit()` once the caller has committed.
 */
export async function recordAppliedAdjustment(
  input: RecordedAdjustmentInput,
  tx: Tx,
): Promise<{ adjustment: AdjustmentDoc; ledger: StockLedgerResult }> {
  if (!isAdjustmentReason(input.reason)) throw new ValidationError({ reason: ["Unknown reason"] });
  if (!isValidId(input.source.id)) throw new ValidationError({ source: ["Unknown source document"] });
  const lines = await snapshotLines(input.lines, tx);
  const number = await nextDocumentNumberFor("adjustment", { seedFrom: { column: stockAdjustments.number }, locationId: input.locationId });
  const requestedBy = actorOf(input.actor, isValidId);
  const created = await insertAdjustment(
    tx,
    {
      _id: newId(),
      number,
      locationId: idOf(input.locationId),
      reason: input.reason,
      note: input.note?.trim() || null,
      status: "applied",
      movementKind: input.movementKind,
      totalQtyChange: roundQuantity(lines.reduce((sum, line) => sum + line.qtyChange, 0)),
      sourceKind: input.source.kind,
      sourceId: idOf(input.source.id),
      sourceNumber: input.source.number?.trim() || null,
      requestedByUserId: requestedBy.userId,
      requestedByName: requestedBy.name,
      appliedAt: new Date(),
    },
    lines,
  );
  const { saved, ledger } = await applyDocument(created, input.actor, tx);
  return { adjustment: saved, ledger };
}

// ---------------------------------------------------------------------------
// Decide
// ---------------------------------------------------------------------------

async function loadForDecision(id: string, actor: InventoryActor) {
  if (!isValidId(id)) throw new NotFoundError("Adjustment");
  if (!canApproveStock(actor)) throw new AuthorizationError("You cannot approve stock adjustments");
  const doc = await findAdjustment(db, eq(stockAdjustments._id, idOf(id)));
  if (!doc || !canAccessLocation(actor.scope, doc.locationId)) throw new NotFoundError("Adjustment");
  if (doc.status !== "pending") throw new ConflictError(`This adjustment was already ${doc.status}`);
  if (raisedBy(doc, actor) && (await separateApprover())) {
    throw new AuthorizationError("Another approver decides this adjustment: you raised it, and Settings → Inventory asks for another person to approve");
  }
  return doc;
}

/** The decision's columns: who decided, when, and the note when one was given. */
function decision(actor: InventoryActor, note: string | undefined) {
  const decidedBy = actorOf(actor, isValidId);
  return {
    decidedByUserId: decidedBy.userId,
    decidedByName: decidedBy.name,
    decidedAt: new Date(),
    ...(note ? { decisionNote: note } : {}),
  };
}

/** Approves a pending adjustment and moves its stock. A level too short to cover it keeps the document pending (409). */
export async function approveStockAdjustment(id: string, actor: InventoryActor, note?: string, serials?: ItemSerials): Promise<AdjustmentView> {
  const pending = await loadForDecision(id, actor);

  const { saved, ledger } = await inStockTransaction("inventory.adjustment.approve", async (tx) => {
    const [claimed] = await tx
      .update(stockAdjustments)
      .set({ status: "applied", ...decision(actor, note), appliedAt: new Date() })
      .where(and(eq(stockAdjustments._id, pending._id), eq(stockAdjustments.status, "pending")))
      .returning();
    if (!claimed) throw new ConflictError("This adjustment was already decided");
    const [doc] = await withLines(tx, [claimed]);
    const applied = await applyDocument(doc!, actor, tx);
    await adjustDocumentSerials(tx, doc!, serials, actor);
    return applied;
  });

  await ledger.afterCommit();
  // accounting: stock_adjustment
  await postStockAdjustmentSafely(saved._id);
  await audit(actor.audit, {
    action: "APPROVAL",
    resource: "inventory",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Approved stock adjustment ${saved.number}` },
  });
  return toView(saved, (await locationNames([saved.locationId])).get(saved.locationId) ?? "", actor);
}

export async function rejectStockAdjustment(id: string, actor: InventoryActor, note?: string): Promise<AdjustmentView> {
  const pending = await loadForDecision(id, actor);
  const [row] = await db
    .update(stockAdjustments)
    .set({ status: "rejected", ...decision(actor, note) })
    .where(and(eq(stockAdjustments._id, pending._id), eq(stockAdjustments.status, "pending")))
    .returning();
  if (!row) throw new ConflictError("This adjustment was already decided");
  const [saved] = await withLines(db, [row]);
  await audit(actor.audit, {
    action: "REJECTION",
    resource: "inventory",
    resourceId: saved!._id,
    resourceName: saved!.number,
    changes: { summary: `Rejected stock adjustment ${saved!.number}` },
  });
  return toView(saved!, (await locationNames([saved!.locationId])).get(saved!.locationId) ?? "", actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getStockAdjustment(id: string, viewer: InventoryViewer): Promise<AdjustmentView> {
  if (!isValidId(id)) throw new NotFoundError("Adjustment");
  const doc = await findAdjustment(db, eq(stockAdjustments._id, idOf(id)));
  if (!doc || !canAccessLocation(viewer.scope, doc.locationId)) throw new NotFoundError("Adjustment");
  return toView(doc, (await locationNames([doc.locationId])).get(doc.locationId) ?? "", viewer, await separateApprover());
}

export async function listStockAdjustments(
  query: AdjustmentListQuery,
  viewer: InventoryViewer,
): Promise<ListResult<AdjustmentView>> {
  if (query.location && !canAccessLocation(viewer.scope, query.location)) return listResult([], query.page, query.limit, 0);
  const where = and(
    inScope(viewer.scope, stockAdjustments.locationId),
    query.location ? eq(stockAdjustments.locationId, idOf(query.location)) : undefined,
    query.status && query.status !== "all" ? eq(stockAdjustments.status, query.status) : undefined,
    query.search ? ilike(stockAdjustments.number, likeContains(query.search)) : undefined,
    withinWindow(stockAdjustments.createdAt, await inventoryDateWindow(query.date)),
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(stockAdjustments)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(stockAdjustments.number), createdAt: stockAdjustments.createdAt },
          [desc(stockAdjustments.createdAt), desc(stockAdjustments._id)],
        ),
      )
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ count: count() }).from(stockAdjustments).where(where),
  ]);
  const [docs, names, separate] = await Promise.all([
    withLines(db, rows),
    locationNames(rows.map((row) => row.locationId)),
    separateApprover(),
  ]);
  return listResult(
    docs.map((doc) => toView(doc, names.get(doc.locationId) ?? "", viewer, separate)),
    query.page,
    query.limit,
    total?.count ?? 0,
  );
}

/** How many adjustments wait for a decision in the viewer's branches (the nav badge, the page's banner). */
export async function countPendingAdjustments(viewer: InventoryViewer): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(stockAdjustments)
    .where(and(eq(stockAdjustments.status, "pending"), inScope(viewer.scope, stockAdjustments.locationId)));
  return row?.count ?? 0;
}
