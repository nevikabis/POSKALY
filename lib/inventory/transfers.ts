import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { postTransferSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { audit, auditCreate } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import { recordAppliedAdjustment } from "@/lib/inventory/adjustments";
import type { InventoryActor, InventoryViewer } from "@/lib/inventory/inventory-actor";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import type {
  CreateTransferInput,
  ReceiveTransferInput,
  TransferListQuery,
  UpdateTransferInput,
} from "@/lib/inventory/inventory-schemas";
import { actorOf, eitherInScope, idOf, itemKey, locationNames, readLocations, readStockProducts, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { resolveStockItems } from "@/lib/inventory/stock-items";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { cancelTransferSerials, receiveTransferSerials, shipTransferSerials, type ItemSerials } from "@/lib/inventory/serials";
import { isKnownCost, roundQuantity } from "@/lib/inventory/stock-math";
import {
  TransferReceiptError,
  canTransitionTransferStatus,
  hasTransferReceipts,
  planTransferReceipt,
  remainingTransferQuantity,
  transferAccess,
  type TransferAccess,
  type TransferEventType,
  type TransferLifecycleStatus,
} from "@/lib/inventory/transfer-rules";
import { db } from "@/lib/pg/client";
import { locations, stockBatches, stockLevels, transferItems, transfers, type TransferEventEntry } from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Stock transfers between branches, on the ledger (main-app's `transfers.ts`,
 * ported). See lib/inventory/transfer-rules.ts for the workflow.
 *
 * Every status change is a claim — `update … where id = … and status = …` —
 * made inside the same transaction as the stock it moves, so two requests can
 * never ship, receive or cancel the same transfer twice, and a transfer is
 * never "shipped but its stock not taken". A receipt carries the caller's
 * key: the same key again is a replay and changes nothing.
 *
 * On PostgreSQL a transfer is a `transfers` row and its `transfer_items`
 * rows, in `position` order; its history (`events`) is a JSONB array that
 * only grows.
 */

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

type TransferRow = typeof transfers.$inferSelect;
type TransferItemRow = typeof transferItems.$inferSelect;

/** One transfer as the service works with it: the row and its items, in order. */
export interface TransferDoc extends TransferRow {
  items: TransferItemRow[];
}

/** An item before it is written: what `transfer_items` takes, less the row's own keys. */
type NewTransferItem = Omit<typeof transferItems.$inferInsert, "_id" | "transferId" | "position">;

async function withItems(executor: Executor, rows: readonly TransferRow[]): Promise<TransferDoc[]> {
  if (rows.length === 0) return [];
  const items = await executor
    .select()
    .from(transferItems)
    .where(inArray(transferItems.transferId, rows.map((row) => row._id)))
    .orderBy(asc(transferItems.transferId), asc(transferItems.position));
  const byTransfer = new Map<string, TransferItemRow[]>();
  for (const item of items) byTransfer.set(item.transferId, [...(byTransfer.get(item.transferId) ?? []), item]);
  return rows.map((row) => ({ ...row, items: byTransfer.get(row._id) ?? [] }));
}

async function findTransfer(executor: Executor, where: SQL, lock = false): Promise<TransferDoc | null> {
  const query = executor.select().from(transfers).where(where).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  if (!row) return null;
  return (await withItems(executor, [row]))[0] ?? null;
}

async function insertItems(tx: Tx, transferId: string, items: readonly NewTransferItem[]): Promise<void> {
  if (items.length === 0) return;
  await tx.insert(transferItems).values(items.map((item, position) => ({ ...item, _id: newId(), transferId, position })));
}

/** The history entries as one JSONB array, to append with `events || …`. */
const appended = (events: readonly TransferEventEntry[]) => sql`${transfers.events} || ${JSON.stringify(events)}::jsonb`;

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface TransferItemView {
  productId: string;
  variantId: string | null;
  name: string;
  variantName?: string;
  sku?: string;
  quantity: number;
  receivedQuantity: number;
  rejectedQuantity: number;
  outstanding: number;
  unit: { symbol: string; decimals: number } | null;
  /** On hand at the source right now, less what other transfers ready to ship from it promised (G5): shown while the transfer has not shipped. */
  availableAtSource?: number;
  /** Only with `products.view_cost`; absent until it ships. */
  unitCost?: number | null;
}

export interface TransferEventView {
  id: string;
  type: TransferEventType;
  at: string;
  actorName?: string;
  note?: string;
  lines?: Array<{ name: string; accepted: number; rejected: number }>;
}

export interface TransferView {
  id: string;
  number: string;
  from: { id: string; name: string };
  to: { id: string; name: string };
  status: TransferLifecycleStatus;
  items: TransferItemView[];
  totalUnits: number;
  receivedUnits: number;
  rejectedUnits: number;
  outstandingUnits: number;
  note?: string;
  reference?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  shippedAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  events: TransferEventView[];
  access: TransferAccess;
  /** Lines the source cannot cover right now (a draft or ready transfer): shipping would be refused. */
  shortLines: number;
}

export interface TransferListRow {
  id: string;
  number: string;
  from: { id: string; name: string };
  to: { id: string; name: string };
  status: TransferLifecycleStatus;
  lines: number;
  totalUnits: number;
  settledUnits: number;
  reference?: string;
  updatedAt: string;
}

export function scopeSet(viewer: Pick<InventoryViewer, "scope">): ReadonlySet<string> | null {
  return viewer.scope.locationIds === null ? null : new Set(viewer.scope.locationIds);
}

export async function viewTransfer(doc: TransferDoc, viewer: InventoryViewer): Promise<TransferView> {
  const beforeShipping = doc.status === "requested" || doc.status === "draft" || doc.status === "ready_to_ship";
  const productIds = [...new Set(doc.items.map((item) => item.productId))];
  const [names, products, levels, promised] = await Promise.all([
    locationNames([doc.fromLocationId, doc.toLocationId]),
    readStockProducts(db, { ids: productIds }),
    beforeShipping && productIds.length
      ? db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
          .from(stockLevels)
          .where(and(eq(stockLevels.locationId, doc.fromLocationId), inArray(stockLevels.productId, productIds)))
      : Promise.resolve([]),
    // G5: what other transfers ready to ship from the same branch already promised.
    beforeShipping
      ? committedStock(
          doc.items.map((item) => ({ productId: item.productId, variantId: item.variantId ?? null })),
          [doc.fromLocationId],
          doc._id,
        )
      : Promise.resolve(new Map<string, number>()),
  ]);
  const onHand = new Map(levels.map((level) => [itemKey(level), level.onHand]));
  const label = new Map(doc.items.map((item) => [itemKey(item), item.variantName ? `${item.productName} / ${item.variantName}` : item.productName]));

  const items = doc.items.map((item): TransferItemView => {
    const available = beforeShipping ? roundQuantity((onHand.get(itemKey(item)) ?? 0) - (promised.get(itemKey(item)) ?? 0)) : undefined;
    const unit = products.get(item.productId)?.unit ?? null;
    return {
      productId: item.productId,
      variantId: item.variantId ?? null,
      name: item.productName,
      ...(item.variantName ? { variantName: item.variantName } : {}),
      ...(item.sku ? { sku: item.sku } : {}),
      quantity: item.quantity,
      receivedQuantity: item.receivedQuantity ?? 0,
      rejectedQuantity: item.rejectedQuantity ?? 0,
      outstanding: remainingTransferQuantity(item),
      unit,
      ...(available !== undefined ? { availableAtSource: available } : {}),
      ...(viewer.canViewCost && isKnownCost(item.unitCost) ? { unitCost: item.unitCost } : {}),
    };
  });

  const sum = (pick: (item: TransferItemView) => number) => roundQuantity(items.reduce((total, item) => total + pick(item), 0));
  return {
    id: doc._id,
    number: doc.number,
    from: { id: doc.fromLocationId, name: names.get(doc.fromLocationId) ?? "" },
    to: { id: doc.toLocationId, name: names.get(doc.toLocationId) ?? "" },
    status: doc.status,
    items,
    totalUnits: sum((item) => item.quantity),
    receivedUnits: sum((item) => item.receivedQuantity),
    rejectedUnits: sum((item) => item.rejectedQuantity),
    outstandingUnits: sum((item) => item.outstanding),
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.reference ? { reference: doc.reference } : {}),
    ...(doc.createdByName ? { createdBy: doc.createdByName } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    ...(doc.shippedAt ? { shippedAt: doc.shippedAt.toISOString() } : {}),
    ...(doc.completedAt ? { completedAt: doc.completedAt.toISOString() } : {}),
    ...(doc.cancelledAt ? { cancelledAt: doc.cancelledAt.toISOString() } : {}),
    events: (doc.events ?? []).map(
      (event): TransferEventView => ({
        id: event._id,
        type: event.type,
        at: new Date(event.at).toISOString(),
        ...(event.actor?.name ? { actorName: event.actor.name } : {}),
        ...(event.note ? { note: event.note } : {}),
        ...(event.lines
          ? { lines: event.lines.map((line) => ({ name: label.get(itemKey(line)) ?? "", accepted: line.accepted, rejected: line.rejected })) }
          : {}),
      }),
    ),
    access: transferAccess({ fromLocationId: doc.fromLocationId, toLocationId: doc.toLocationId }, scopeSet(viewer)),
    shortLines: beforeShipping ? items.filter((item) => (item.availableAtSource ?? 0) < item.quantity).length : 0,
  };
}

// ---------------------------------------------------------------------------
// Loading and guards
// ---------------------------------------------------------------------------

/** One history entry, as `events` keeps it: its own id, the time as ISO text, and who did it. */
export function newEvent(
  type: TransferEventType,
  actor: { userId?: string; name?: string },
  extra: Partial<Pick<TransferEventEntry, "note" | "lines">> = {},
): TransferEventEntry {
  const who = actorOf(actor, isValidId);
  return {
    _id: newId(),
    type,
    at: new Date().toISOString(),
    ...(who.userId || who.name ? { actor: { ...(who.userId ? { userId: who.userId } : {}), ...(who.name ? { name: who.name } : {}) } } : {}),
    ...extra,
  };
}

export async function loadTransfer(id: string, viewer: InventoryViewer): Promise<TransferDoc> {
  if (!isValidId(id)) throw new NotFoundError("Transfer");
  const doc = await findTransfer(db, eq(transfers._id, idOf(id)));
  if (!doc) throw new NotFoundError("Transfer");
  const access = transferAccess({ fromLocationId: doc.fromLocationId, toLocationId: doc.toLocationId }, scopeSet(viewer));
  if (!access.canView) throw new NotFoundError("Transfer");
  return doc;
}

/** The transfer, once the caller is known to act at the end the action belongs to. */
async function loadFor(id: string, actor: InventoryViewer, end: "send" | "receive" | "edit"): Promise<TransferDoc> {
  const doc = await loadTransfer(id, actor);
  const access = transferAccess({ fromLocationId: doc.fromLocationId, toLocationId: doc.toLocationId }, scopeSet(actor));
  const allowed = end === "send" ? access.canSend : end === "receive" ? access.canReceive : access.canEdit;
  if (!allowed) {
    throw new AuthorizationError(
      end === "receive" ? "Only the receiving branch can receive this transfer" : "Only the sending branch can do this to the transfer",
    );
  }
  return doc;
}

export const CHANGED = "This transfer was changed by someone else. Reload it and try again.";

export async function requireEnds(fromId: string, toId: string) {
  if (fromId === toId) throw new ValidationError({ toLocationId: ["Source and destination must be different"] });
  const byId = await readLocations(db, [fromId, toId].filter((id) => isValidId(id)));
  for (const [field, id] of [["fromLocationId", fromId], ["toLocationId", toId]] as const) {
    const row = byId.get(idOf(id));
    if (!row) throw new ValidationError({ [field]: ["Unknown branch"] });
    if (row.stocksInventory === false) throw new ValidationError({ [field]: ["This branch does not hold stock"] });
    if (row.isActive === false) throw new ValidationError({ [field]: ["This branch is switched off"] });
  }
}

export async function snapshotItems(items: CreateTransferInput["items"]): Promise<NewTransferItem[]> {
  const resolved = await resolveStockItems(
    items.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity })),
    "items",
  );
  return resolved.map((item, index) => ({
    productId: item.productId,
    variantId: item.variantId,
    productName: item.productName,
    variantName: item.variantName ?? null,
    // The transfer model upper-cased its SKU snapshot.
    sku: item.sku ? item.sku.toUpperCase() : null,
    quantity: roundQuantity(items[index]!.quantity),
    receivedQuantity: 0,
    rejectedQuantity: 0,
  }));
}

/** A new transfer and its items, in one transaction; a request key another request used first gives that transfer instead. */
export async function insertTransfer(
  values: Omit<typeof transfers.$inferInsert, "createdAt" | "updatedAt">,
  items: readonly NewTransferItem[],
): Promise<TransferDoc> {
  if (items.length === 0) throw new ValidationError({ items: ["At least one transfer item is required"] });
  return withTransaction("inventory.transfer.create", async (tx) => {
    const now = new Date();
    const [row] = await tx
      .insert(transfers)
      .values({ ...values, createdAt: now, updatedAt: now })
      .returning();
    await insertItems(tx, row!._id, items);
    return (await withItems(tx, [row!]))[0]!;
  });
}

/** The transfer a request key made, if any. */
export async function transferByRequestKey(requestKey: string): Promise<TransferDoc | null> {
  return findTransfer(db, eq(transfers.requestKey, requestKey));
}

// ---------------------------------------------------------------------------
// Create, edit, ready, back to draft
// ---------------------------------------------------------------------------

export async function createTransfer(input: CreateTransferInput & { requestKey?: string }, actor: InventoryActor): Promise<TransferView> {
  // Whoever sends holds the source; the destination may be any branch that stocks.
  if (!(actor.scope.locationIds === null || actor.scope.locationIds.includes(input.fromLocationId))) {
    throw new AuthorizationError("You can only send from a branch you work at");
  }
  if (input.requestKey) {
    const existing = await transferByRequestKey(input.requestKey);
    if (existing) return viewTransfer(await loadTransfer(existing._id, actor), actor);
  }
  await requireEnds(input.fromLocationId, input.toLocationId);
  const items = await snapshotItems(input.items);
  const number = await nextDocumentNumberFor("transfer", { seedFrom: { column: transfers.number }, locationId: input.fromLocationId });

  const events = [newEvent("created", actor)];
  if (input.status === "ready_to_ship") events.push(newEvent("ready_to_ship", actor));
  const createdBy = actorOf(actor, isValidId);
  let saved: TransferDoc;
  try {
    saved = await insertTransfer(
      {
        _id: newId(),
        number,
        fromLocationId: idOf(input.fromLocationId),
        toLocationId: idOf(input.toLocationId),
        status: input.status,
        note: input.note?.trim() || null,
        reference: input.reference?.trim() || null,
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        events,
        requestKey: input.requestKey ?? null,
      },
      items,
    );
  } catch (error) {
    if (input.requestKey && isUniqueViolation(error)) {
      const winner = await transferByRequestKey(input.requestKey);
      if (winner) return viewTransfer(winner, actor);
    }
    throw error;
  }
  await auditCreate(actor.audit, "transfer", saved._id, { number: saved.number, status: saved.status, lines: saved.items.length }, saved.number);
  return viewTransfer(saved, actor);
}

/** Edits a draft: its branches, lines, reference or note. */
export async function updateDraftTransfer(id: string, input: UpdateTransferInput, actor: InventoryActor): Promise<TransferView> {
  const current = await loadFor(id, actor, "edit");
  if (current.status !== "draft") throw new ValidationError({ status: ["Only draft transfers can be edited"] });
  if (!(actor.scope.locationIds === null || actor.scope.locationIds.includes(input.fromLocationId))) {
    throw new AuthorizationError("You can only send from a branch you work at");
  }
  await requireEnds(input.fromLocationId, input.toLocationId);
  const items = await snapshotItems(input.items);
  if (items.length === 0) throw new ValidationError({ items: ["At least one transfer item is required"] });

  const saved = await withTransaction("inventory.transfer.edit", async (tx) => {
    const [row] = await tx
      .update(transfers)
      .set({
        fromLocationId: idOf(input.fromLocationId),
        toLocationId: idOf(input.toLocationId),
        note: input.note?.trim() ?? "",
        reference: input.reference?.trim() ?? "",
        events: appended([newEvent("updated", actor)]),
      })
      .where(and(eq(transfers._id, current._id), eq(transfers.status, "draft")))
      .returning();
    if (!row) return null;
    await tx.delete(transferItems).where(eq(transferItems.transferId, row._id));
    await insertItems(tx, row._id, items);
    return (await withItems(tx, [row]))[0]!;
  });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, { action: "UPDATE", resource: "transfer", resourceId: id, resourceName: saved.number, changes: { summary: `Edited draft transfer ${saved.number}` } });
  return viewTransfer(saved, actor);
}

/**
 * Moves a transfer from `from` to `to` with a history entry, claimed so two
 * requests cannot both do it. Null when it had moved on meanwhile.
 */
export async function claimTransferStatus(
  executor: Executor,
  id: string,
  from: TransferLifecycleStatus,
  to: TransferLifecycleStatus,
  events: readonly TransferEventEntry[],
  extra: Partial<Pick<typeof transfers.$inferInsert, "shippedAt" | "cancelledAt" | "completedAt">> = {},
  condition?: SQL,
): Promise<TransferDoc | null> {
  const [row] = await executor
    .update(transfers)
    .set({ status: to, ...extra, events: appended(events) })
    .where(and(eq(transfers._id, id), eq(transfers.status, from), condition))
    .returning();
  return row ? ((await withItems(executor, [row]))[0] ?? null) : null;
}

async function plainTransition(id: string, to: TransferLifecycleStatus, event: TransferEventType, actor: InventoryActor, note?: string): Promise<TransferView> {
  const current = await loadFor(id, actor, "send");
  if (!canTransitionTransferStatus(current.status, to)) {
    throw new ValidationError({ status: [`A ${current.status.replace("_", " ")} transfer cannot move to ${to.replace("_", " ")}`] });
  }
  const saved = await claimTransferStatus(
    db,
    current._id,
    current.status,
    to,
    [newEvent(event, actor, note ? { note } : {})],
    to === "cancelled" ? { cancelledAt: new Date() } : {},
  );
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "transfer",
    resourceId: id,
    resourceName: saved.number,
    changes: { before: { status: current.status }, after: { status: to }, summary: `Transfer ${saved.number}: ${current.status} → ${to}` },
  });
  return viewTransfer(saved, actor);
}

export const markTransferReady = (id: string, actor: InventoryActor) => plainTransition(id, "ready_to_ship", "ready_to_ship", actor);
export const returnTransferToDraft = (id: string, actor: InventoryActor) => plainTransition(id, "draft", "returned_to_draft", actor);

// ---------------------------------------------------------------------------
// Ship, cancel, receive: the ones that move stock
// ---------------------------------------------------------------------------

const lineRef = (item: { productId: unknown; variantId?: unknown }) => `${String(item.productId)}${item.variantId ? `-${String(item.variantId)}` : ""}`;

/** G11: `qty` units of the shipped batches, after the first `skip` (landed by an earlier receipt), in shipping order. */
function shippedPortions(batches: NonNullable<TransferItemRow["batches"]>, skip: number, qty: number) {
  const portions: Array<{ number: string; expiry: string | null; manufactured?: string; qty: number; unitCost?: number }> = [];
  let toSkip = skip;
  let need = qty;
  for (const portion of batches) {
    if (need <= 0) break;
    const free = roundQuantity(portion.qty - Math.min(toSkip, portion.qty));
    toSkip = roundQuantity(Math.max(0, toSkip - portion.qty));
    const take = roundQuantity(Math.min(free, need));
    if (take <= 0) continue;
    // The batch lands at what it cost where it left, not the sender's average.
    portions.push({
      number: portion.number,
      expiry: portion.expiry ?? null,
      // The batch's made day travels with it, so a new batch at the receiver keeps it.
      ...(portion.manufactured ? { manufactured: portion.manufactured } : {}),
      qty: take,
      ...(isKnownCost(portion.unitCost) ? { unitCost: portion.unitCost } : {}),
    });
    need = roundQuantity(need - take);
  }
  return portions;
}

/** G11: the cost of each batch the shipped lines left, at the sender, by `<product>|<variant>|<number>`. */
async function sentBatchCosts(
  fromLocationId: string,
  lines: ReadonlyArray<{ productId: string; variantId: string | null; batches?: Array<{ number: string }> }>,
  tx: Tx,
): Promise<Map<string, number>> {
  const sent = lines.filter((line) => line.batches && line.batches.length > 0);
  if (sent.length === 0) return new Map();
  const rows = await tx
    .select({ productId: stockBatches.productId, variantId: stockBatches.variantId, number: stockBatches.number, unitCost: stockBatches.unitCost })
    .from(stockBatches)
    .where(
      and(
        eq(stockBatches.locationId, fromLocationId),
        inArray(stockBatches.productId, [...new Set(sent.map((line) => line.productId))]),
        inArray(stockBatches.number, [...new Set(sent.flatMap((line) => line.batches!.map((portion) => portion.number)))]),
      ),
    );
  return new Map(rows.filter((row) => isKnownCost(row.unitCost)).map((row) => [`${itemKey(row)}|${row.number}`, row.unitCost as number]));
}

/** The units leave the source (`transfer_out`); each line remembers what a unit cost there. */
export async function shipTransfer(id: string, actor: InventoryActor, serials?: ItemSerials): Promise<TransferView> {
  const current = await loadFor(id, actor, "send");
  if (current.status !== "ready_to_ship") throw new ValidationError({ status: ["Only a transfer that is ready to ship can be shipped"] });

  const { saved, ledger } = await inStockTransaction("inventory.transfer.ship", async (tx) => {
    const claimed = await claimTransferStatus(tx, current._id, "ready_to_ship", "in_transit", [newEvent("shipped", actor)], { shippedAt: new Date() });
    if (!claimed) throw new ConflictError(CHANGED);

    const result = await applyStockMovements(
      claimed.items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId ?? null,
        locationId: claimed.fromLocationId,
        qty: -item.quantity,
        kind: "transfer_out" as const,
        ref: lineRef(item),
      })),
      {
        key: `transfer:${claimed._id}:ship`,
        actor: { userId: actor.userId, name: actor.name },
        source: { kind: "transfer", id: claimed._id, number: claimed.number },
        tx,
      },
    );
    // CRM 2 P35: the units with serial numbers it names are on their way.
    await shipTransferSerials(tx, { transferId: claimed._id, fromLocationId: claimed.fromLocationId, toLocationId: claimed.toLocationId, items: claimed.items, serials, userId: actor.userId });
    const costs = new Map(result.lines.map((line) => [itemKey(line), line.unitCost]));
    // G11: the batches each line left in, so they land in the same ones.
    const shipped = new Map(result.lines.map((line) => [itemKey(line), line.batches]));
    // G11: and what a unit of each of those batches cost at the sender, for the batch it lands in.
    const batchCost = await sentBatchCosts(claimed.fromLocationId, result.lines, tx);
    const items = claimed.items.map((item) => {
      const cost = costs.get(itemKey(item));
      const batches = shipped.get(itemKey(item))?.map((portion) => {
        const known = batchCost.get(`${itemKey(item)}|${portion.number}`);
        return { ...portion, ...(known === undefined ? {} : { unitCost: known }) };
      });
      return { ...item, ...(cost === undefined ? {} : { unitCost: cost }), ...(batches && batches.length > 0 ? { batches } : {}) };
    });
    const values = sql.join(
      items.map((item) => sql`(${item._id}::varchar, ${item.unitCost}::numeric, ${item.batches ? JSON.stringify(item.batches) : null}::jsonb)`),
      sql`, `,
    );
    if (items.length > 0) {
      await tx.execute(sql`
        update ${transferItems} as i set unit_cost = v.unit_cost, batches = v.batches
        from (values ${values}) as v(id, unit_cost, batches) where i.id = v.id`);
    }
    return { saved: { ...claimed, items }, ledger: result };
  });

  await ledger.afterCommit();
  // accounting: transfer (the value moves from the sender's inventory to the receiver's; postings.ts transferJournal)
  await postTransferSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "transfer",
    resourceId: id,
    resourceName: saved.number,
    changes: { before: { status: "ready_to_ship" }, after: { status: "in_transit" }, summary: `Shipped transfer ${saved.number}` },
  });
  return viewTransfer(saved, actor);
}

/**
 * Cancels a transfer. Before shipping nothing has moved; in transit the units
 * go back to the source — which is why it is refused once anything has been
 * received, when some units have already landed at the destination.
 */
export async function cancelTransfer(id: string, actor: InventoryActor, note?: string): Promise<TransferView> {
  const current = await loadFor(id, actor, "send");
  if (current.status !== "in_transit") return plainTransition(id, "cancelled", "cancelled", actor, note);
  if (hasTransferReceipts(current.items)) {
    throw new ValidationError({
      status: ["Items on this transfer have already been received. Receive or reject the rest instead of cancelling."],
    });
  }

  const { saved, ledger } = await inStockTransaction("inventory.transfer.cancel", async (tx) => {
    const claimed = await claimTransferStatus(
      tx,
      current._id,
      "in_transit",
      "cancelled",
      [newEvent("cancelled", actor, note ? { note } : {})],
      { cancelledAt: new Date() },
      sql`not exists (select 1 from ${transferItems} where ${transferItems.transferId} = ${transfers._id}
        and (${transferItems.receivedQuantity} > 0 or ${transferItems.rejectedQuantity} > 0))`,
    );
    if (!claimed) throw new ConflictError(CHANGED);

    // The units that left the source come back to it, at the cost they left with.
    const result = await applyStockMovements(
      claimed.items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId ?? null,
        locationId: claimed.fromLocationId,
        qty: item.quantity,
        kind: "transfer_in" as const,
        ...(isKnownCost(item.unitCost) ? { unitCost: item.unitCost } : {}),
        ref: lineRef(item),
        reason: "Transfer cancelled",
        ...(item.batches && item.batches.length > 0 ? { batches: shippedPortions(item.batches, 0, item.quantity) } : {}),
      })),
      {
        key: `transfer:${claimed._id}:cancel`,
        actor: { userId: actor.userId, name: actor.name },
        source: { kind: "transfer", id: claimed._id, number: claimed.number },
        tx,
      },
    );
    await cancelTransferSerials(tx, { transferId: claimed._id, fromLocationId: claimed.fromLocationId, userId: actor.userId });
    return { saved: claimed, ledger: result };
  });

  await ledger.afterCommit();
  // accounting: transfer (the ship journal reversed; postings.ts transferJournal) — and units back at a
  // source sold short since are re-costed now (G3's true-up), not by the next reconcile.
  await postTransferSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "transfer",
    resourceId: id,
    resourceName: saved.number,
    changes: { before: { status: "in_transit" }, after: { status: "cancelled" }, summary: `Cancelled transfer ${saved.number} in transit` },
  });
  return viewTransfer(saved, actor);
}

/** A client key made safe for a ledger key and bounded in length. */
function receiptKeyOf(userId: string, key: string | undefined): string {
  return createHash("sha256").update(`${userId}:${key ?? randomUUID()}`).digest("hex").slice(0, 32);
}

/**
 * Records units arriving at the destination. Accepted units land there
 * (`transfer_in`, at the cost they left the source with); rejected units land
 * and are written off in the same transaction as a `transfer_rejected`
 * adjustment. Completes the transfer once nothing is outstanding. The same
 * `requestKey` again returns the transfer as the first call left it.
 */
export async function receiveTransfer(
  id: string,
  input: ReceiveTransferInput,
  actor: InventoryActor,
  requestKey?: string,
): Promise<TransferView> {
  const current = await loadFor(id, actor, "receive");
  const key = receiptKeyOf(actor.userId, requestKey);

  const outcome = await inStockTransaction("inventory.transfer.receive", async (tx) => {
    // Taken for this transaction: a second receipt landing at once waits, then runs again on this one's figures.
    const doc = await findTransfer(tx, eq(transfers._id, current._id), true);
    if (!doc) throw new NotFoundError("Transfer");
    if (doc.receiptKeys.includes(key)) return { saved: doc, ledgers: [] as Array<{ afterCommit: () => Promise<void> }> };
    if (doc.status !== "in_transit") throw new ValidationError({ status: ["Only a transfer in transit can be received"] });

    let plan: ReturnType<typeof planTransferReceipt>;
    try {
      plan = planTransferReceipt(
        doc.items.map((item) => ({
          productId: item.productId,
          variantId: item.variantId ?? "",
          quantity: item.quantity,
          receivedQuantity: item.receivedQuantity ?? 0,
          rejectedQuantity: item.rejectedQuantity ?? 0,
        })),
        input.lines.map((line) => ({ productId: idOf(line.productId), variantId: line.variantId ? idOf(line.variantId) : "", accepted: line.accepted, rejected: line.rejected })),
      );
    } catch (error) {
      if (error instanceof TransferReceiptError) throw new ValidationError({ lines: [error.message] });
      throw error;
    }

    // One entry per item: a line listed twice on the transfer may have been filled in two steps.
    const perItem = new Map<string, { accepted: number; rejected: number }>();
    for (const line of plan.lines) {
      const k = `${line.productId}|${line.variantId}`;
      const entry = perItem.get(k) ?? { accepted: 0, rejected: 0 };
      perItem.set(k, { accepted: roundQuantity(entry.accepted + line.accepted), rejected: roundQuantity(entry.rejected + line.rejected) });
    }
    const itemByKey = new Map(doc.items.map((item) => [itemKey(item), item]));

    const lines = [...perItem.entries()].map(([k, amount]) => {
      const item = itemByKey.get(k)!;
      return {
        productId: item.productId,
        variantId: item.variantId ?? null,
        locationId: doc.toLocationId,
        // Everything that arrived lands; what was rejected is written off below.
        qty: roundQuantity(amount.accepted + amount.rejected),
        kind: "transfer_in" as const,
        ...(isKnownCost(item.unitCost) ? { unitCost: item.unitCost } : {}),
        ref: lineRef(item),
        // G11: into the batches it shipped in, after the units an earlier receipt landed.
        ...(item.batches && item.batches.length > 0
          ? {
              batches: shippedPortions(
                item.batches,
                roundQuantity((item.receivedQuantity ?? 0) + (item.rejectedQuantity ?? 0)),
                roundQuantity(amount.accepted + amount.rejected),
              ),
            }
          : {}),
      };
    });

    const arrival = await applyStockMovements(lines, {
      key: `transfer:${doc._id}:receipt:${key}`,
      actor: { userId: actor.userId, name: actor.name },
      source: { kind: "transfer", id: doc._id, number: doc.number },
      tx,
    });
    const ledgers = [arrival];
    // CRM 2 P35: the accepted units with serial numbers land, the rejected ones are written off.
    await receiveTransferSerials(tx, { transferId: doc._id, fromLocationId: doc.fromLocationId, toLocationId: doc.toLocationId, lines: input.lines, userId: actor.userId });

    const writeOff = [...perItem.entries()].flatMap(([k, amount]) =>
      amount.rejected > 0 ? [{ productId: itemByKey.get(k)!.productId, variantId: itemByKey.get(k)!.variantId ?? null, qtyChange: -amount.rejected }] : [],
    );
    if (writeOff.length > 0) {
      const { ledger } = await recordAppliedAdjustment(
        {
          locationId: doc.toLocationId,
          reason: "transfer_rejected",
          movementKind: "adjustment",
          note: `${doc.number}${input.note ? `: ${input.note}` : ""}`,
          lines: writeOff,
          source: { kind: "transfer", id: doc._id, number: doc.number },
          actor: { userId: actor.userId, name: actor.name },
        },
        tx,
      );
      ledgers.push(ledger);
    }

    const now = new Date();
    const receipt = newEvent("received", actor, {
      ...(input.note ? { note: input.note } : {}),
      lines: plan.lines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId || null,
        accepted: line.accepted,
        rejected: line.rejected,
      })),
    });
    const events = [receipt, ...(plan.completes ? [newEvent("completed", actor)] : [])];
    const quantities = sql.join(
      doc.items.map(
        (item, index) => sql`(${item._id}::varchar, ${plan.items[index]!.receivedQuantity}::numeric, ${plan.items[index]!.rejectedQuantity}::numeric)`,
      ),
      sql`, `,
    );
    const [row] = await tx
      .update(transfers)
      .set({
        ...(plan.completes ? { status: "completed" as const, completedAt: now } : {}),
        events: appended(events),
        receiptKeys: sql`array_append(${transfers.receiptKeys}, ${key}::text)`,
      })
      .where(and(eq(transfers._id, doc._id), eq(transfers.status, "in_transit"), sql`not (${key}::text = any(${transfers.receiptKeys}))`))
      .returning();
    if (!row) throw new ConflictError(CHANGED);
    await tx.execute(sql`
      update ${transferItems} as i set received_quantity = v.received, rejected_quantity = v.rejected
      from (values ${quantities}) as v(id, received, rejected) where i.id = v.id`);
    const saved = (await withItems(tx, [row]))[0]!;
    return { saved, ledgers };
  });

  for (const ledger of outcome.ledgers) await ledger.afterCommit();
  if (outcome.ledgers.length > 0) {
    // accounting: transfer (the receipt; a rejected line is also a `stock_adjustment`, reason transfer_rejected)
    await postTransferSafely(idOf(id));
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "transfer",
      resourceId: id,
      resourceName: outcome.saved.number,
      changes: { summary: `Received items on transfer ${outcome.saved.number}${outcome.saved.status === "completed" ? " (completed)" : ""}` },
    });
  }
  return viewTransfer(outcome.saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getTransfer(id: string, viewer: InventoryViewer): Promise<TransferView> {
  return viewTransfer(await loadTransfer(id, viewer), viewer);
}

export async function listTransfers(query: TransferListQuery, viewer: InventoryViewer): Promise<ListResult<TransferListRow>> {
  let search: SQL | undefined;
  if (query.search) {
    const pattern = likeContains(query.search);
    // A branch's name matches too: search by where it is going as well as by its number.
    const places = (await db.select({ _id: locations._id }).from(locations).where(ilike(locations.name, pattern))).map((place) => place._id);
    search = or(
      ilike(transfers.number, pattern),
      ilike(transfers.reference, pattern),
      ...(places.length ? [inArray(transfers.fromLocationId, places), inArray(transfers.toLocationId, places)] : []),
    );
  }
  const where = and(
    eitherInScope(viewer.scope, transfers.fromLocationId, transfers.toLocationId),
    query.status && query.status !== "all" ? eq(transfers.status, query.status) : undefined,
    query.location ? or(eq(transfers.fromLocationId, idOf(query.location)), eq(transfers.toLocationId, idOf(query.location))) : undefined,
    withinWindow(transfers.createdAt, await inventoryDateWindow(query.date)),
    search,
  );

  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(transfers)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(transfers.number), updatedAt: transfers.updatedAt },
          [desc(transfers.createdAt), desc(transfers._id)],
        ),
      )
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ count: count() }).from(transfers).where(where),
  ]);
  const [docs, names] = await Promise.all([withItems(db, rows), locationNames(rows.flatMap((row) => [row.fromLocationId, row.toLocationId]))]);
  const list = docs.map(
    (doc): TransferListRow => ({
      id: doc._id,
      number: doc.number,
      from: { id: doc.fromLocationId, name: names.get(doc.fromLocationId) ?? "" },
      to: { id: doc.toLocationId, name: names.get(doc.toLocationId) ?? "" },
      status: doc.status,
      lines: doc.items.length,
      totalUnits: roundQuantity(doc.items.reduce((sum, item) => sum + item.quantity, 0)),
      settledUnits: roundQuantity(doc.items.reduce((sum, item) => sum + (item.receivedQuantity ?? 0) + (item.rejectedQuantity ?? 0), 0)),
      ...(doc.reference ? { reference: doc.reference } : {}),
      updatedAt: doc.updatedAt.toISOString(),
    }),
  );
  return listResult(list, query.page, query.limit, total?.count ?? 0);
}

/** The items of transfers at `status`, for these products, with the condition given: the open-transfer figures read them. */
async function openTransferItems(
  status: TransferLifecycleStatus,
  items: ReadonlyArray<{ productId: string }>,
  condition: SQL | undefined,
  what: string,
): Promise<Array<Pick<TransferItemRow, "productId" | "variantId" | "quantity" | "receivedQuantity" | "rejectedQuantity">>> {
  return db
    .select({
      productId: transferItems.productId,
      variantId: transferItems.variantId,
      quantity: transferItems.quantity,
      receivedQuantity: transferItems.receivedQuantity,
      rejectedQuantity: transferItems.rejectedQuantity,
    })
    .from(transferItems)
    .innerJoin(transfers, eq(transfers._id, transferItems.transferId))
    .where(and(eq(transfers.status, status), inArray(transferItems.productId, [...new Set(items.map((item) => idOf(item.productId)))]), condition))
    .catch((error: unknown) => {
      // A missing figure must not take the inventory list down with it.
      console.error(`Failed to read ${what} transfer stock:`, error);
      return [];
    });
}

/**
 * Units on their way to a branch: shipped on a transfer and not yet received
 * or rejected. They left the source's stock at ship time and are in nobody's
 * on-hand count until they arrive, so without this an inventory row simply
 * reads as having lost them. Per item, for transfers bound for `locationIds`
 * (null: any).
 */
export async function incomingStock(
  items: ReadonlyArray<{ productId: string; variantId: string | null }>,
  locationIds: readonly string[] | null,
): Promise<Map<string, number>> {
  const incoming = new Map<string, number>();
  if (items.length === 0) return incoming;
  const rows = await openTransferItems(
    "in_transit",
    items,
    locationIds ? inArray(transfers.toLocationId, locationIds.map(idOf)) : undefined,
    "incoming",
  );
  for (const item of rows) {
    const k = itemKey(item);
    incoming.set(k, roundQuantity((incoming.get(k) ?? 0) + remainingTransferQuantity(item)));
  }
  return incoming;
}

/**
 * Units promised away from a branch (G5): on a transfer marked ready to
 * ship from it and not shipped yet. They are still on its shelf and in its
 * on-hand count, so a second transfer, or a sale, could take them first;
 * the screens show them beside the on-hand figure (nothing refuses a
 * movement over them: the ledger reads on hand only). Per item, for
 * transfers leaving `locationIds` (null: any), less `exceptTransferId`.
 * A held till sale is not here: it lives in the till's browser, not the
 * server.
 */
export async function committedStock(
  items: ReadonlyArray<{ productId: string; variantId: string | null }>,
  locationIds: readonly string[] | null,
  exceptTransferId?: string,
): Promise<Map<string, number>> {
  const committed = new Map<string, number>();
  if (items.length === 0) return committed;
  const rows = await openTransferItems(
    "ready_to_ship",
    items,
    and(locationIds ? inArray(transfers.fromLocationId, locationIds.map(idOf)) : undefined, exceptTransferId ? ne(transfers._id, exceptTransferId) : undefined),
    "committed",
  );
  for (const item of rows) {
    const k = itemKey(item);
    committed.set(k, roundQuantity((committed.get(k) ?? 0) + item.quantity));
  }
  return committed;
}
