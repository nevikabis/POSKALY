import "server-only";

import { and, asc, count, desc, eq, gt, ilike, inArray, notExists, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit, auditCreate } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { newId } from "@/lib/ids";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import { idOf, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { goodsReceipts, products, purchaseOrderLines, purchaseOrders } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { readSellableItems } from "@/lib/products/product-read";
import {
  allowedPurchaseOrderActions,
  canActOnPurchaseOrder,
  purchaseOrderActions,
  receivableQuantity,
  type PurchaseOrderAction,
} from "@/lib/purchasing/po-rules";
import {
  actorColumns,
  orderEventEntry,
  readPurchaseOrder,
  unitColumns,
  type PurchaseOrderEventRecord,
  type PurchaseOrderLineRecord,
  type PurchaseOrderRecord,
} from "@/lib/purchasing/purchase-records";
import type { PurchasingActor, PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import {
  actorRef,
  assertVisible,
  branchCondition,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  purchasingSettings,
  requireStockingBranch,
  requireSupplier,
} from "@/lib/purchasing/purchasing-context";
import type { CreatePurchaseOrderInput, PurchaseOrderInput, PurchaseOrderListQuery } from "@/lib/purchasing/purchasing-schemas";
import { purchaseDocumentAmounts } from "@/lib/purchasing/purchase-totals";
import type { PurchaseOrderEventType, PurchaseOrderStatus } from "@/lib/purchasing/purchase-statuses";
import { checkPurchaseOrder } from "@/lib/purchasing/purchase-validation";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { loadTaxTables, taxGroupFrom } from "@/lib/tax/tax-data";
// Posmic CG-37 (D-490): a line ordered in a pack (a carton of 24): kept in the base unit, the pack beside it.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { linePackOf, packColumnsOf, packedQuantity, perBase, readLinePacks } from "@/lib/pack-units/pack-unit-lines";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * Purchase orders: what the business asks a supplier for, for one branch.
 * The workflow is lib/purchasing/po-rules.ts; goods arrive through
 * lib/purchasing/goods-receipts.ts, the only writer of `receivedQuantity`.
 *
 * Every status change is a claim — `update … where id = … and status = …` —
 * so two people cannot send, cancel or close the same order twice. A create
 * carries the caller's key: the same key returns the same order.
 *
 * On PostgreSQL an order is a `purchase_orders` row and its
 * `purchase_order_lines` rows, in `position` order (lib/purchasing/
 * purchase-records.ts reads them back as the document); its history
 * (`events`) is a JSONB array that only grows.
 */

export interface PurchaseOrderLineView {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  productName: string;
  variantName?: string;
  sku?: string;
  unit: { name: string; symbol: string; decimals: number };
  quantity: number;
  unitCost: number;
  receivedQuantity: number;
  receivableQuantity: number;
  tax: { groupId: string | null; groupName?: string; rate: number };
  taxable: number;
  taxAmount: number;
  total: number;
  /** G11: the item is kept by batch: a receipt names its batch number. */
  trackBatches: boolean;
  /** The item's shelf life in days: a made day fills the expiry on the receive form. */
  shelfLifeDays?: number;
  /** Posmic CG-37 (D-490): ordered in a pack: `quantity`, `unitCost` and the received figures stay the base unit's. */
  pack?: LinePack;
}

export interface PurchaseOrderEventView {
  id: string;
  type: PurchaseOrderEventType;
  at: string;
  by?: string;
  note?: string;
  goodsReceiptId?: string;
  goodsReceiptNumber?: string;
}

export interface PurchaseOrderView {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  status: PurchaseOrderStatus;
  orderDate: string;
  expectedDate?: string;
  pricesIncludeTax: boolean;
  currency: string;
  lines: PurchaseOrderLineView[];
  subtotal: number;
  taxTotal: number;
  total: number;
  orderedUnits: number;
  receivedUnits: number;
  supplierReference?: string;
  note?: string;
  createdBy?: string;
  sentAt?: string;
  sentBy?: string;
  closedAt?: string;
  cancelledAt?: string;
  events: PurchaseOrderEventView[];
  receipts: Array<{ id: string; number: string; receivedAt: string; totalValue: number; reversed: boolean }>;
  /** What this viewer may do with it now. */
  can: Record<PurchaseOrderAction, boolean>;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseOrderListRow {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  status: PurchaseOrderStatus;
  orderDate: string;
  expectedDate?: string;
  total: number;
  currency: string;
  lines: number;
  orderedUnits: number;
  receivedUnits: number;
  supplierReference?: string;
  updatedAt: string;
}

const CHANGED = "This order was changed by someone else. Reload it and try again.";

const units = (lines: readonly Pick<PurchaseOrderLineRecord, "quantity" | "receivedQuantity">[], field: "quantity" | "receivedQuantity") =>
  roundQuantity(lines.reduce((sum, line) => sum + (Number(line[field]) || 0), 0));

function lineView(line: PurchaseOrderLineRecord, batched: ReadonlyMap<string, number | null> = new Map()): PurchaseOrderLineView {
  const shelfLifeDays = batched.get(String(line.productId));
  const taxable = line.tax?.taxable ?? 0;
  const taxAmount = line.tax?.tax ?? 0;
  return {
    id: String(line._id),
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    name: line.variantName ? `${line.productName} / ${line.variantName}` : line.productName,
    productName: line.productName,
    ...(line.variantName ? { variantName: line.variantName } : {}),
    ...(line.sku ? { sku: line.sku } : {}),
    unit: { name: line.unit?.name ?? "Piece", symbol: line.unit?.symbol ?? "pc", decimals: line.unit?.decimals ?? 0 },
    quantity: line.quantity,
    unitCost: line.unitCost,
    receivedQuantity: line.receivedQuantity ?? 0,
    receivableQuantity: receivableQuantity(line),
    tax: { groupId: line.tax?.groupId ?? null, ...(line.tax?.groupName ? { groupName: line.tax.groupName } : {}), rate: line.tax?.rate ?? 0 },
    taxable,
    taxAmount,
    total: Math.round((taxable + taxAmount) * 1e6) / 1e6,
    trackBatches: batched.has(String(line.productId)),
    ...(shelfLifeDays ? { shelfLifeDays } : {}),
    ...(line.pack ? { pack: line.pack } : {}),
  };
}

async function viewOrder(doc: PurchaseOrderRecord, viewer: PurchasingViewer): Promise<PurchaseOrderView> {
  const productIds = [...new Set(doc.lines.map((line) => line.productId))];
  const [names, receipts, batchedRows] = await Promise.all([
    locationNames([doc.locationId]),
    db
      .select({ _id: goodsReceipts._id, number: goodsReceipts.number, receivedAt: goodsReceipts.receivedAt, totalValue: goodsReceipts.totalValue, status: goodsReceipts.status })
      .from(goodsReceipts)
      .where(eq(goodsReceipts.purchaseOrderId, doc._id))
      .orderBy(asc(goodsReceipts.receivedAt), asc(goodsReceipts._id)),
    // G11: which lines' items are kept by batch.
    productIds.length
      ? db
          .select({ _id: products._id, shelfLifeDays: products.shelfLifeDays })
          .from(products)
          .where(and(inArray(products._id, productIds), eq(products.trackBatches, true)))
      : Promise.resolve([] as Array<{ _id: string; shelfLifeDays: number | null }>),
  ]);
  const batched = new Map(batchedRows.map((row) => [String(row._id), row.shelfLifeDays] as const));
  const allowed = new Set(allowedPurchaseOrderActions(doc, viewer.permissions));
  return {
    id: String(doc._id),
    number: doc.number,
    supplier: { id: String(doc.supplierId), name: doc.supplierName },
    location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
    status: doc.status,
    orderDate: doc.orderDate.toISOString(),
    ...(doc.expectedDate ? { expectedDate: doc.expectedDate.toISOString() } : {}),
    pricesIncludeTax: doc.pricesIncludeTax === true,
    currency: doc.currency,
    lines: doc.lines.map((line) => lineView(line, batched)),
    subtotal: doc.subtotal,
    taxTotal: doc.taxTotal,
    total: doc.total,
    orderedUnits: units(doc.lines, "quantity"),
    receivedUnits: units(doc.lines, "receivedQuantity"),
    ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    ...(doc.sentAt ? { sentAt: doc.sentAt.toISOString() } : {}),
    ...(doc.sentBy?.name ? { sentBy: doc.sentBy.name } : {}),
    ...(doc.closedAt ? { closedAt: doc.closedAt.toISOString() } : {}),
    ...(doc.cancelledAt ? { cancelledAt: doc.cancelledAt.toISOString() } : {}),
    events: (doc.events ?? []).map((event) => ({
      id: String(event._id),
      type: event.type,
      at: event.at.toISOString(),
      ...(event.actor?.name ? { by: event.actor.name } : {}),
      ...(event.note ? { note: event.note } : {}),
      ...(event.goodsReceiptId ? { goodsReceiptId: String(event.goodsReceiptId) } : {}),
      ...(event.goodsReceiptNumber ? { goodsReceiptNumber: event.goodsReceiptNumber } : {}),
    })),
    receipts: receipts.map((receipt) => ({
      id: String(receipt._id),
      number: receipt.number,
      receivedAt: receipt.receivedAt.toISOString(),
      totalValue: receipt.totalValue,
      reversed: receipt.status === "reversed",
    })),
    can: {
      edit: allowed.has("edit"),
      send: allowed.has("send"),
      return_to_draft: allowed.has("return_to_draft"),
      receive: allowed.has("receive"),
      close: allowed.has("close"),
      cancel: allowed.has("cancel"),
    },
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function newOrderEvent(
  type: PurchaseOrderEventType,
  actor: Pick<PurchasingViewer, "userId" | "name">,
  extra: Partial<PurchaseOrderEventRecord> = {},
): PurchaseOrderEventRecord {
  return { _id: newId(), type, at: new Date(), actor: actorRef(actor), ...extra };
}

/** History entries added to an order's `events` (an `update … set events = …`). */
export function appendOrderEvents(events: readonly PurchaseOrderEventRecord[]): SQL {
  return sql`${purchaseOrders.events} || ${JSON.stringify(events.map(orderEventEntry))}::jsonb`;
}

/** The order, if this viewer may see its branch (404 otherwise). */
export async function loadPurchaseOrder(id: string, viewer: PurchasingViewer): Promise<PurchaseOrderRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Purchase order");
  const doc = await readPurchaseOrder(id);
  if (!doc) throw new NotFoundError("Purchase order");
  assertVisible(viewer, doc.locationId, "Purchase order");
  return doc;
}

/** Snapshots an order's lines: the items, their units, the cost and the tax each carries. */
async function buildOrderLines(
  input: Pick<PurchaseOrderInput, "lines" | "locationId" | "pricesIncludeTax">,
  settings: { currency: string; rounding: "document" | "line" },
) {
  const seen = new Map<string, number>();
  input.lines.forEach((line, index) => {
    const key = `${idOf(line.productId)}|${line.variantId ? idOf(line.variantId) : ""}`;
    if (seen.has(key)) throw new ValidationError({ [`lines.${index}.productId`]: [`This item is on line ${(seen.get(key) ?? 0) + 1} already`] });
    seen.set(key, index);
  });
  const tables = await loadTaxTables();
  const items = await readSellableItems(
    input.lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null })),
    { locationId: input.locationId, tables },
  );
  // Posmic CG-37 (D-490): the packs the lines are ordered in (bought in), and each line's base quantity.
  const packs = await readLinePacks(
    input.lines.map((line) => ({ productId: idOf(line.productId), variantId: line.variantId ? idOf(line.variantId) : null, packUnitId: line.packUnitId ?? null })),
    "buy",
  );
  const baseQuantities = input.lines.map((line, index) => {
    const pack = packs[index];
    const item = items[index]!;
    return pack ? packedQuantity(line.quantity, pack, item.unit.decimals, `lines.${index}.quantity`, item.unit.symbol) : line.quantity;
  });
  const groups: Array<ResolvedTaxGroup | null> = input.lines.map((line, index) => {
    const item = items[index]!;
    if (!item.tracksStock) {
      throw new ValidationError({ [`lines.${index}.productId`]: ["Only products that hold stock are ordered; bill a service as a charge"] });
    }
    if (item.status === "archived") throw new ValidationError({ [`lines.${index}.productId`]: ["This product is archived"] });
    if (!packs[index] && !isValidQuantity(line.quantity, item.unit.decimals)) {
      throw new ValidationError({
        [`lines.${index}.quantity`]: [item.unit.decimals === 0 ? "This product is bought in whole units" : `This unit allows up to ${item.unit.decimals} decimals`],
      });
    }
    if (line.taxGroupId === undefined) return item.taxGroup;
    if (line.taxGroupId === null) return null;
    const group = taxGroupFrom(tables, line.taxGroupId);
    if (!group) throw new ValidationError({ [`lines.${index}.taxGroupId`]: ["Unknown tax group"] });
    return group;
  });
  // Posmic CG-37 (D-490): a pack's line in the base unit, its value the pack's (its cost ÷ factor unrounded here).
  const amounts = purchaseDocumentAmounts(
    input.lines.map((line, index) => ({ quantity: baseQuantities[index]!, unitPrice: packs[index] ? line.unitCost / packs[index]!.factor : line.unitCost, group: groups[index]! })),
    { inclusive: input.pricesIncludeTax === true, rounding: settings.rounding, currency: settings.currency },
  );
  const lines: PurchaseOrderLineRecord[] = input.lines.map((line, index) => {
    const item = items[index]!;
    const pack = packs[index];
    return {
      _id: newId(),
      productId: idOf(item.productId),
      variantId: item.variantId ? idOf(item.variantId) : null,
      productName: item.productName,
      ...(item.variantName ? { variantName: item.variantName } : {}),
      ...(item.sku ? { sku: item.sku } : {}),
      unit: { name: item.unit.name, symbol: item.unit.symbol, decimals: item.unit.decimals },
      quantity: roundQuantity(baseQuantities[index]!),
      unitCost: roundCost(pack ? perBase(line.unitCost, pack) : line.unitCost),
      tax: amounts.lines[index]!.tax,
      receivedQuantity: 0,
      ...(pack ? { pack: linePackOf(pack, line.quantity) } : {}),
    };
  });
  return { lines, amounts };
}

/** An order's lines as `purchase_order_lines` rows, in order. */
async function insertOrderLines(tx: Tx, orderId: string, lines: readonly PurchaseOrderLineRecord[]): Promise<void> {
  if (lines.length === 0) return;
  await tx.insert(purchaseOrderLines).values(
    lines.map((line, position) => ({
      _id: line._id,
      purchaseOrderId: orderId,
      position,
      productId: idOf(line.productId),
      variantId: line.variantId ? idOf(line.variantId) : null,
      productName: line.productName,
      variantName: line.variantName ?? null,
      sku: line.sku ?? null,
      ...unitColumns(line.unit),
      quantity: line.quantity,
      unitCost: line.unitCost,
      tax: line.tax,
      receivedQuantity: line.receivedQuantity ?? 0,
      ...packColumnsOf(line.pack),
    })),
  );
}

function assertMayOrderAt(actor: PurchasingViewer, locationId: string) {
  try {
    assertLocationAccess(actor.scope, locationId);
  } catch {
    throw new AuthorizationError("You can only order for a branch you work at");
  }
}

/** The order a request key made, if any. */
async function orderByRequestKey(requestKey: string): Promise<PurchaseOrderRecord | null> {
  const [row] = await db.select({ _id: purchaseOrders._id }).from(purchaseOrders).where(eq(purchaseOrders.requestKey, requestKey)).limit(1);
  return row ? readPurchaseOrder(row._id) : null;
}

// ---------------------------------------------------------------------------
// Create, edit
// ---------------------------------------------------------------------------

export async function createPurchaseOrder(
  input: CreatePurchaseOrderInput & { requestKey?: string },
  actor: PurchasingActor,
): Promise<PurchaseOrderView> {
  if (!hasPermission(actor.permissions, "purchasing.create")) throw new AuthorizationError("You cannot create purchase orders");
  if (input.send && !hasPermission(actor.permissions, "purchasing.approve")) {
    throw new AuthorizationError("Sending an order needs the right to approve purchase orders; save it as a draft");
  }
  assertMayOrderAt(actor, input.locationId);
  if (input.requestKey) {
    const existing = await orderByRequestKey(input.requestKey);
    if (existing) return viewOrder(existing, actor);
  }
  const [supplier, , settings] = await Promise.all([
    requireSupplier(input.supplierId, { active: true }),
    requireStockingBranch(input.locationId),
    purchasingSettings(),
  ]);
  const { lines, amounts } = await buildOrderLines(input, settings);
  const number = await nextDocumentNumberFor("po", { seedFrom: { column: purchaseOrders.number }, locationId: input.locationId });
  const now = new Date();
  const events = [newOrderEvent("created", actor)];
  if (input.send) events.push(newOrderEvent("sent", actor));

  const doc: Omit<PurchaseOrderRecord, "createdAt" | "updatedAt"> = {
    _id: newId(),
    number,
    supplierId: idOf(supplier.id),
    supplierName: supplier.name,
    locationId: idOf(input.locationId),
    status: input.send ? "sent" : "draft",
    orderDate: input.orderDate ?? now,
    ...(input.expectedDate ? { expectedDate: input.expectedDate } : {}),
    pricesIncludeTax: input.pricesIncludeTax === true,
    currency: settings.currency,
    lines,
    subtotal: amounts.subtotal,
    taxTotal: amounts.taxTotal,
    total: amounts.total,
    ...(input.supplierReference ? { supplierReference: input.supplierReference } : {}),
    ...(input.note ? { note: input.note } : {}),
    createdBy: actorRef(actor),
    ...(input.send ? { sentAt: now, sentBy: actorRef(actor) } : {}),
    events,
    ...(input.requestKey ? { requestKey: input.requestKey } : {}),
  };
  checkPurchaseOrder(doc);

  let saved: PurchaseOrderRecord;
  try {
    saved = await withTransaction("purchasing.purchase_order.create", async (tx) => {
      const createdBy = actorColumns(doc.createdBy);
      const sentBy = actorColumns(doc.sentBy);
      await tx.insert(purchaseOrders).values({
        _id: doc._id,
        number: doc.number,
        supplierId: doc.supplierId,
        supplierName: doc.supplierName,
        locationId: doc.locationId,
        status: doc.status,
        orderDate: doc.orderDate,
        expectedDate: doc.expectedDate ?? null,
        pricesIncludeTax: doc.pricesIncludeTax,
        currency: doc.currency,
        subtotal: doc.subtotal,
        taxTotal: doc.taxTotal,
        total: doc.total,
        supplierReference: doc.supplierReference ?? null,
        note: doc.note ?? null,
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        sentAt: doc.sentAt ?? null,
        sentByUserId: sentBy.userId,
        sentByName: sentBy.name,
        events: doc.events.map(orderEventEntry),
        requestKey: doc.requestKey ?? null,
        createdAt: now,
        updatedAt: now,
      });
      await insertOrderLines(tx, doc._id, doc.lines);
      return (await readPurchaseOrder(doc._id, tx))!;
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await orderByRequestKey(input.requestKey);
      if (winner) return viewOrder(winner, actor);
    }
    throw error;
  }
  await auditCreate(
    actor.audit,
    "purchase",
    String(saved._id),
    { kind: "purchase_order", number: saved.number, supplier: saved.supplierName, status: saved.status, total: saved.total, lines: saved.lines.length },
    saved.number,
  );
  return viewOrder(saved, actor);
}

/** Edits a draft: its supplier, branch, dates, lines, reference or note. */
export async function updateDraftPurchaseOrder(id: string, input: PurchaseOrderInput, actor: PurchasingActor): Promise<PurchaseOrderView> {
  const current = await loadPurchaseOrder(id, actor);
  if (!purchaseOrderActions(current).has("edit")) throw new ValidationError({ status: ["Only a draft order can be edited"] });
  if (!canActOnPurchaseOrder("edit", current, actor.permissions)) throw new AuthorizationError("You cannot edit purchase orders");
  assertMayOrderAt(actor, input.locationId);
  const [supplier, , settings] = await Promise.all([
    requireSupplier(input.supplierId, { active: true }),
    requireStockingBranch(input.locationId),
    purchasingSettings(),
  ]);
  const { lines, amounts } = await buildOrderLines(input, settings);
  const saved = await withTransaction("purchasing.purchase_order.edit", async (tx) => {
    const [row] = await tx
      .update(purchaseOrders)
      .set({
        supplierId: idOf(supplier.id),
        supplierName: supplier.name,
        locationId: idOf(input.locationId),
        orderDate: input.orderDate ?? current.orderDate,
        expectedDate: input.expectedDate ?? null,
        pricesIncludeTax: input.pricesIncludeTax === true,
        currency: settings.currency,
        subtotal: amounts.subtotal,
        taxTotal: amounts.taxTotal,
        total: amounts.total,
        supplierReference: input.supplierReference ?? "",
        note: input.note ?? "",
        events: appendOrderEvents([newOrderEvent("edited", actor)]),
      })
      .where(and(eq(purchaseOrders._id, current._id), eq(purchaseOrders.status, "draft")))
      .returning({ _id: purchaseOrders._id });
    if (!row) return null;
    // A draft has no receipts: its lines are replaced whole, as `$set: { lines }` did.
    await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, row._id));
    await insertOrderLines(tx, row._id, lines);
    return readPurchaseOrder(row._id, tx);
  });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "purchase",
    resourceId: id,
    resourceName: saved.number,
    changes: { summary: `Edited draft purchase order ${saved.number}`, after: { supplier: saved.supplierName, total: saved.total, lines: saved.lines.length } },
  });
  return viewOrder(saved, actor);
}

// ---------------------------------------------------------------------------
// Send, back to draft, close, cancel
// ---------------------------------------------------------------------------

const TARGET: Record<Exclude<PurchaseOrderAction, "edit" | "receive">, { status: PurchaseOrderStatus; event: PurchaseOrderEventType }> = {
  send: { status: "sent", event: "sent" },
  return_to_draft: { status: "draft", event: "returned_to_draft" },
  close: { status: "closed", event: "closed" },
  cancel: { status: "cancelled", event: "cancelled" },
};

function refusal(action: keyof typeof TARGET, order: PurchaseOrderRecord): string {
  const status = order.status.replace("_", " ");
  const arrived = order.lines.some((line) => (line.receivedQuantity ?? 0) > 0);
  if ((action === "cancel" || action === "return_to_draft") && arrived && order.status !== "closed") {
    return "Goods have arrived on this order: close it instead";
  }
  const done = { send: "sent", return_to_draft: "returned to draft", close: "closed", cancel: "cancelled" }[action];
  return `A ${status} order cannot be ${done}`;
}

async function transition(
  id: string,
  action: keyof typeof TARGET,
  actor: PurchasingActor,
  note?: string,
): Promise<PurchaseOrderView> {
  const current = await loadPurchaseOrder(id, actor);
  if (!purchaseOrderActions(current).has(action)) {
    throw new ValidationError({ status: [refusal(action, current)] });
  }
  if (!canActOnPurchaseOrder(action, current, actor.permissions)) throw new AuthorizationError("You cannot do this to purchase orders");
  const { status, event } = TARGET[action];
  const now = new Date();
  const sentBy = actorColumns(actorRef(actor));
  const [row] = await db
    .update(purchaseOrders)
    .set({
      status,
      ...(action === "send" ? { sentAt: now, sentByUserId: sentBy.userId, sentByName: sentBy.name } : {}),
      ...(action === "close" ? { closedAt: now } : {}),
      ...(action === "cancel" ? { cancelledAt: now } : {}),
      events: appendOrderEvents([newOrderEvent(event, actor, note ? { note } : {})]),
    })
    .where(
      and(
        eq(purchaseOrders._id, current._id),
        eq(purchaseOrders.status, current.status),
        // Back to draft and cancel only while nothing has arrived.
        action === "return_to_draft" || action === "cancel"
          ? notExists(
              db
                .select({ one: sql`1` })
                .from(purchaseOrderLines)
                .where(and(eq(purchaseOrderLines.purchaseOrderId, purchaseOrders._id), gt(purchaseOrderLines.receivedQuantity, 0))),
            )
          : undefined,
      ),
    )
    .returning({ _id: purchaseOrders._id });
  const saved = row ? await readPurchaseOrder(row._id) : null;
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "purchase",
    resourceId: id,
    resourceName: saved.number,
    changes: { before: { status: current.status }, after: { status }, summary: `Purchase order ${saved.number}: ${current.status} → ${status}${note ? ` (${note})` : ""}` },
  });
  return viewOrder(saved, actor);
}

export const sendPurchaseOrder = (id: string, actor: PurchasingActor) => transition(id, "send", actor);
export const returnPurchaseOrderToDraft = (id: string, actor: PurchasingActor, note?: string) => transition(id, "return_to_draft", actor, note);
export const closePurchaseOrder = (id: string, actor: PurchasingActor, note?: string) => transition(id, "close", actor, note);
export const cancelPurchaseOrder = (id: string, actor: PurchasingActor, note?: string) => transition(id, "cancel", actor, note);

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getPurchaseOrder(id: string, viewer: PurchasingViewer): Promise<PurchaseOrderView> {
  return viewOrder(await loadPurchaseOrder(id, viewer), viewer);
}

/** The orders the list's filters ask for, at the viewer's branches: the list and its export read the same set. */
export async function purchaseOrderListFilter(
  query: Pick<PurchaseOrderListQuery, "status" | "supplierId" | "search" | "location" | "date">,
  viewer: PurchasingViewer,
): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    branchCondition(viewer, purchaseOrders.locationId, query.location),
    withinWindow(purchaseOrders.orderDate, await inventoryDateWindow(query.date)),
  ];
  if (query.status === "open") conditions.push(inArray(purchaseOrders.status, ["sent", "partially_received"]));
  else if (query.status !== "all") conditions.push(eq(purchaseOrders.status, query.status));
  if (query.supplierId) conditions.push(eq(purchaseOrders.supplierId, idOf(query.supplierId)));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(or(ilike(purchaseOrders.number, pattern), ilike(purchaseOrders.supplierName, pattern), ilike(purchaseOrders.supplierReference, pattern)));
  }
  return and(...conditions);
}

/** Σ of a line field over each order's lines, beside its row. */
const orderLineSum = (field: typeof purchaseOrderLines.quantity | typeof purchaseOrderLines.receivedQuantity) =>
  sql<string>`(select coalesce(sum(${field}), 0) from ${purchaseOrderLines} where ${purchaseOrderLines.purchaseOrderId} = ${purchaseOrders._id})`.mapWith(parseNumeric);

/** The columns a list row and an export row read, with their lines counted and summed. */
export const ORDER_LIST_COLUMNS = {
  _id: purchaseOrders._id,
  number: purchaseOrders.number,
  supplierId: purchaseOrders.supplierId,
  supplierName: purchaseOrders.supplierName,
  supplierReference: purchaseOrders.supplierReference,
  locationId: purchaseOrders.locationId,
  status: purchaseOrders.status,
  orderDate: purchaseOrders.orderDate,
  expectedDate: purchaseOrders.expectedDate,
  currency: purchaseOrders.currency,
  subtotal: purchaseOrders.subtotal,
  taxTotal: purchaseOrders.taxTotal,
  total: purchaseOrders.total,
  createdByName: purchaseOrders.createdByName,
  note: purchaseOrders.note,
  createdAt: purchaseOrders.createdAt,
  updatedAt: purchaseOrders.updatedAt,
  lineCount: sql<number>`(select count(*)::int from ${purchaseOrderLines} where ${purchaseOrderLines.purchaseOrderId} = ${purchaseOrders._id})`,
  orderedUnits: orderLineSum(purchaseOrderLines.quantity),
  receivedUnits: orderLineSum(purchaseOrderLines.receivedQuantity),
};

export async function listPurchaseOrders(query: PurchaseOrderListQuery, viewer: PurchasingViewer): Promise<ListResult<PurchaseOrderListRow>> {
  const where = await purchaseOrderListFilter(query, viewer);
  const [docs, [{ total }]] = await Promise.all([
    db
      .select(ORDER_LIST_COLUMNS)
      .from(purchaseOrders)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(purchaseOrders.number), supplier: naturalSortKey(purchaseOrders.supplierName), total: purchaseOrders.total, orderDate: purchaseOrders.orderDate },
          [desc(purchaseOrders.createdAt), desc(purchaseOrders._id)],
        ),
      )
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(purchaseOrders).where(where) as Promise<Array<{ total: number }>>,
  ]);
  const names = await locationNames(docs.map((doc) => doc.locationId));
  const rows = docs.map(
    (doc): PurchaseOrderListRow => ({
      id: doc._id,
      number: doc.number,
      supplier: { id: doc.supplierId, name: doc.supplierName },
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      status: doc.status,
      orderDate: doc.orderDate.toISOString(),
      ...(doc.expectedDate ? { expectedDate: doc.expectedDate.toISOString() } : {}),
      total: doc.total,
      currency: doc.currency,
      lines: doc.lineCount,
      orderedUnits: roundQuantity(doc.orderedUnits),
      receivedUnits: roundQuantity(doc.receivedUnits),
      ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
      updatedAt: doc.updatedAt.toISOString(),
    }),
  );
  return listResult(rows, query.page, query.limit, total);
}

/**
 * Units on order and not arrived yet, per item, for orders bound for
 * `locationIds` (null: any branch) that are sent or part-received: the
 * inventory list's Incoming column adds them to what is in transit.
 */
export async function incomingFromPurchaseOrders(
  items: ReadonlyArray<{ productId: string; variantId: string | null }>,
  locationIds: readonly string[] | null,
): Promise<Map<string, number>> {
  const incoming = new Map<string, number>();
  if (items.length === 0 || (locationIds !== null && locationIds.length === 0)) return incoming;
  const wanted = new Set(items.map((item) => `${idOf(item.productId)}|${item.variantId ? idOf(item.variantId) : ""}`));
  const lines = await db
    .select({
      productId: purchaseOrderLines.productId,
      variantId: purchaseOrderLines.variantId,
      quantity: purchaseOrderLines.quantity,
      receivedQuantity: purchaseOrderLines.receivedQuantity,
    })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders._id, purchaseOrderLines.purchaseOrderId))
    .where(
      and(
        inArray(purchaseOrders.status, ["sent", "partially_received"]),
        inArray(purchaseOrderLines.productId, [...new Set(items.map((item) => idOf(item.productId)))]),
        locationIds ? inArray(purchaseOrders.locationId, locationIds.map(idOf)) : undefined,
      ),
    )
    .catch((error) => {
      // A missing figure must not take the inventory list down with it.
      console.error("Failed to read incoming purchase order stock:", error);
      return [] as Array<Pick<PurchaseOrderLineRecord, "productId" | "variantId" | "quantity" | "receivedQuantity">>;
    });
  for (const line of lines) {
    const key = `${line.productId}|${line.variantId ?? ""}`;
    if (!wanted.has(key)) continue;
    incoming.set(key, roundQuantity((incoming.get(key) ?? 0) + receivableQuantity(line)));
  }
  return incoming;
}
