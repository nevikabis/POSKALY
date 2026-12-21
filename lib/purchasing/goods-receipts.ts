import "server-only";

import { and, asc, count, desc, eq, gt, ilike, inArray, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { postGoodsReceiptSafely } from "@/lib/accounting/post-events";
import { batchDatesProblem, batchNumberOf, expiryProblem, settleBatchDates } from "@/lib/inventory/batch-number";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { newId } from "@/lib/ids";
import { inventoryDateWindow, inventoryToday } from "@/lib/inventory/inventory-period";
import { idOf, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { documentSerials, receiveSerials, reverseReceiptSerials } from "@/lib/inventory/serials";
import { roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { StockLedgerResult } from "@/lib/inventory/stock-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { goodsReceiptLines, goodsReceipts, products, purchaseOrderLines, purchaseOrders, purchaseReturns, supplierBillGoodsReceipts, supplierBills } from "@/lib/pg/schema";
import { inStockTransaction, type Tx } from "@/lib/pg/transaction";
import { readSellableItems } from "@/lib/products/product-read";
// Posmic CG-37 (D-490): a line received in a pack (a carton of 24): stock moves its base units at its cost ÷ factor.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { basePurchaseLine, packColumnsOf, readLinePacks } from "@/lib/pack-units/pack-unit-lines";
import { buyPacksOf, type BuyPack } from "@/lib/pack-units/pack-unit-catalog";
import { billableQuantity, receiptReversalRefusal } from "@/lib/purchasing/bill-rules";
import { canActOnPurchaseOrder, planOrderReceipt, planReceiptReversal } from "@/lib/purchasing/po-rules";
import { appendOrderEvents, loadPurchaseOrder, newOrderEvent } from "@/lib/purchasing/purchase-orders";
import {
  actorColumns,
  readGoodsReceipt,
  readGoodsReceipts,
  readPurchaseOrder,
  unitColumns,
  type GoodsReceiptLineRecord,
  type GoodsReceiptRecord,
  type PurchaseOrderRecord,
} from "@/lib/purchasing/purchase-records";
import type { PurchasingActor, PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import {
  actorRef,
  asValidationError,
  assertNotFuture,
  assertVisible,
  branchCondition,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  purchasingSettings,
  requireStockingBranch,
  requireSupplier,
} from "@/lib/purchasing/purchasing-context";
import type { BillableQuerySchema, GoodsReceiptListQuery, ReceiveGoodsInput } from "@/lib/purchasing/purchasing-schemas";
import { returnableQuantity } from "@/lib/purchasing/return-rules";
import type { GoodsReceiptBillingStatus } from "@/lib/purchasing/purchase-statuses";
import { checkGoodsReceipt } from "@/lib/purchasing/purchase-validation";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { loadTaxTables, taxGroupFrom } from "@/lib/tax/tax-data";
import type * as z from "zod";

/**
 * Goods receipts (GRN): goods that arrived from a supplier at a branch,
 * against a purchase order or without one (the owner's decision). The stock
 * comes in through the one stock writer, `applyStockMovements`
 * (`purchase_receipt` at each line's net unit cost, so the branch's moving
 * average moves), in the same transaction as the receipt and the order's
 * received quantities — the receipt and its stock exist together or not at
 * all. Ledger key `goods_receipt:<id>`: a retried request finds the receipt
 * by its key and changes nothing.
 *
 * A receipt entered by mistake is reversed (`reverseGoodsReceipt`) while
 * nothing on it is billed or returned: the receipt, its order's received
 * quantities and the units leaving stock move back in one transaction, and
 * the books get the reversal after it.
 *
 * On PostgreSQL a receipt is a `goods_receipts` row and its
 * `goods_receipt_lines` rows (lib/purchasing/purchase-records.ts).
 */

/** Undoing a posted document is the accountant's (as a payment's reversal is). */
const RECEIPT_REVERSAL_PERMISSION = "accounting.reverse";

export interface GoodsReceiptLineView {
  id: string;
  purchaseOrderLineId?: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  unit: { name: string; symbol: string; decimals: number };
  quantity: number;
  unitCost: number;
  value: number;
  taxGroupId: string | null;
  billedQuantity: number;
  returnedQuantity: number;
  billableQuantity: number;
  returnableQuantity: number;
  returnSerials?: Array<{ serial: string; serial2: string | null }>;
  /** Reversed: what one unit was worth in stock as it left. */
  reversedUnitCost?: number;
  /** G11: the batch the units arrived in. */
  batchNumber?: string;
  expiryDate?: string | null;
  /** The day the batch was made (MFG), when known. */
  manufacturedDate?: string;
  /** Posmic CG-37 (D-490): received in a pack: `quantity` and `unitCost` stay the base unit's. */
  pack?: LinePack;
}

export interface GoodsReceiptView {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  purchaseOrder?: { id: string; number: string };
  receivedAt: string;
  currency: string;
  lines: GoodsReceiptLineView[];
  totalValue: number;
  billingStatus: GoodsReceiptBillingStatus;
  supplierReference?: string;
  note?: string;
  createdBy?: string;
  bills: Array<{ id: string; number: string; total: number; status: string }>;
  returns: Array<{ id: string; number: string; totalValue: number; returnedAt: string }>;
  status: "posted" | "reversed";
  /** A reversed receipt: when, by whom, why, and what its units were worth in stock as they left. */
  reversed?: { at: string; by?: string; reason?: string; stockValue?: number };
  can: { bill: boolean; return: boolean; reverse: boolean };
  createdAt: string;
}

export interface GoodsReceiptListRow {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  purchaseOrder?: { id: string; number: string };
  receivedAt: string;
  lines: number;
  units: number;
  totalValue: number;
  currency: string;
  billingStatus: GoodsReceiptBillingStatus;
  status: "posted" | "reversed";
  supplierReference?: string;
}

/** One receipt line the bill form may still bill. */
export interface BillableReceiptLineRow {
  goodsReceiptId: string;
  goodsReceiptNumber: string;
  receivedAt: string;
  purchaseOrderNumber?: string;
  lineId: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  unit: { name: string; symbol: string; decimals: number };
  billableQuantity: number;
  unitCost: number;
  taxGroupId: string | null;
  taxGroupName?: string;
  /** Posmic CG-37 (D-490): the packs the item is bought in (a bill may be in any); absent: none. */
  packs?: BuyPack[];
  /** Posmic CG-37 (D-490): the pack the goods arrived in, if any. */
  receivedPack?: LinePack;
}

const lineName = (line: Pick<GoodsReceiptLineRecord, "productName" | "variantName">) =>
  line.variantName ? `${line.productName} / ${line.variantName}` : line.productName;

function lineView(line: GoodsReceiptLineRecord, currency: string, reversed: boolean): GoodsReceiptLineView {
  return {
    id: String(line._id),
    ...(line.purchaseOrderLineId ? { purchaseOrderLineId: String(line.purchaseOrderLineId) } : {}),
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    name: lineName(line),
    ...(line.sku ? { sku: line.sku } : {}),
    unit: { name: line.unit?.name ?? "Piece", symbol: line.unit?.symbol ?? "pc", decimals: line.unit?.decimals ?? 0 },
    quantity: line.quantity,
    unitCost: line.unitCost,
    value: quantizeToCurrency(line.quantity * line.unitCost, currency),
    taxGroupId: line.taxGroupId ?? null,
    billedQuantity: line.billedQuantity ?? 0,
    returnedQuantity: line.returnedQuantity ?? 0,
    billableQuantity: reversed ? 0 : billableQuantity(line),
    returnableQuantity: reversed ? 0 : returnableQuantity(line),
    ...(line.reversedUnitCost !== undefined && line.reversedUnitCost !== null ? { reversedUnitCost: line.reversedUnitCost } : {}),
    ...(line.batchNumber
      ? { batchNumber: line.batchNumber, expiryDate: line.expiryDate ?? null, ...(line.manufacturedDate ? { manufacturedDate: line.manufacturedDate } : {}) }
      : {}),
    // Posmic CG-37 (D-490): received in a pack; the figures above stay the base unit's.
    ...(line.pack ? { pack: line.pack } : {}),
  };
}

async function viewReceipt(doc: GoodsReceiptRecord, viewer: PurchasingViewer): Promise<GoodsReceiptView> {
  const [names, bills, returns, receivedSerials, availableSerials] = await Promise.all([
    locationNames([doc.locationId]),
    db
      .select({ _id: supplierBills._id, number: supplierBills.number, total: supplierBills.total, status: supplierBills.status })
      .from(supplierBills)
      .innerJoin(supplierBillGoodsReceipts, eq(supplierBillGoodsReceipts.supplierBillId, supplierBills._id))
      .where(eq(supplierBillGoodsReceipts.goodsReceiptId, doc._id))
      .orderBy(asc(supplierBills.billDate), asc(supplierBills._id)),
    db
      .select({ _id: purchaseReturns._id, number: purchaseReturns.number, totalValue: purchaseReturns.totalValue, returnedAt: purchaseReturns.returnedAt })
      .from(purchaseReturns)
      .where(eq(purchaseReturns.goodsReceiptId, doc._id))
      .orderBy(asc(purchaseReturns.returnedAt), asc(purchaseReturns._id)),
    documentSerials(db, { type: "receipt", id: doc._id }),
    documentSerials(db, { type: "receipt", id: doc._id }, doc.locationId),
  ]);
  const reversed = doc.status === "reversed";
  const lines = doc.lines.map((line) => ({
    ...lineView(line, doc.currency, reversed),
    ...(receivedSerials.has(line._id) ? {
      returnSerials: (availableSerials.get(line._id) ?? []).map((unit) => ({ serial: unit.serialDisplay ?? unit.serial, serial2: unit.serial2Display ?? unit.serial2 })),
    } : {}),
  }));
  return {
    id: String(doc._id),
    number: doc.number,
    supplier: { id: String(doc.supplierId), name: doc.supplierName },
    location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
    ...(doc.purchaseOrderId ? { purchaseOrder: { id: String(doc.purchaseOrderId), number: doc.purchaseOrderNumber ?? "" } } : {}),
    receivedAt: doc.receivedAt.toISOString(),
    currency: doc.currency,
    lines,
    totalValue: doc.totalValue,
    billingStatus: doc.billingStatus,
    ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    bills: bills.map((bill) => ({ id: String(bill._id), number: bill.number, total: bill.total, status: bill.status })),
    returns: returns.map((entry) => ({ id: String(entry._id), number: entry.number, totalValue: entry.totalValue, returnedAt: entry.returnedAt.toISOString() })),
    status: reversed ? "reversed" : "posted",
    ...(reversed
      ? {
          reversed: {
            at: (doc.reversedAt ?? doc.updatedAt).toISOString(),
            ...(doc.reversedBy?.name ? { by: doc.reversedBy.name } : {}),
            ...(doc.reversalReason ? { reason: doc.reversalReason } : {}),
            ...(typeof doc.reversedStockValue === "number" ? { stockValue: doc.reversedStockValue } : {}),
          },
        }
      : {}),
    can: {
      bill: hasPermission(viewer.permissions, "purchasing.bill") && lines.some((line) => line.billableQuantity > 0),
      return: hasPermission(viewer.permissions, "purchasing.return") && lines.some((line) => line.returnableQuantity > 0),
      reverse: hasPermission(viewer.permissions, RECEIPT_REVERSAL_PERMISSION) && receiptReversalRefusal(doc) === null,
    },
    createdAt: doc.createdAt.toISOString(),
  };
}

/** The receipt, if this viewer may see its branch (404 otherwise). */
export async function loadGoodsReceipt(id: string, viewer: PurchasingViewer): Promise<GoodsReceiptRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Goods receipt");
  const doc = await readGoodsReceipt(id);
  if (!doc) throw new NotFoundError("Goods receipt");
  assertVisible(viewer, doc.locationId, "Goods receipt");
  return doc;
}

/** The receipt a request key made, if any. */
async function receiptByRequestKey(requestKey: string): Promise<GoodsReceiptRecord | null> {
  const [row] = await db.select({ _id: goodsReceipts._id }).from(goodsReceipts).where(eq(goodsReceipts.requestKey, requestKey)).limit(1);
  return row ? readGoodsReceipt(row._id) : null;
}

function quantityProblem(quantity: number, decimals: number): string | null {
  if (isValidQuantity(quantity, decimals)) return null;
  return decimals === 0 ? "This product is bought in whole units" : `This unit allows up to ${decimals} decimals`;
}

/** Sets each order line's received quantity, as the receipt's plan worked it out. */
async function setReceivedQuantities(tx: Tx, received: ReadonlyMap<string, number>, lineIds: Iterable<string>): Promise<void> {
  for (const lineId of new Set(lineIds)) {
    await tx
      .update(purchaseOrderLines)
      .set({ receivedQuantity: received.get(lineId)! })
      .where(eq(purchaseOrderLines._id, idOf(lineId)));
  }
}

// ---------------------------------------------------------------------------
// Receive
// ---------------------------------------------------------------------------

/**
 * Goods arrive. Against an order: each line names an order line and may not
 * take it past what was ordered; its unit cost defaults to the order's net
 * cost. Without one: a supplier, a branch and items, each with its unit cost.
 */
/** G11: a receive line's batch, as the receipt line keeps it; an expiry alone names the batch after its day. */
function batchFields(line: {
  batchNumber?: string;
  expiryDate?: string | null;
  manufacturedDate?: string | null;
}): Pick<GoodsReceiptLineRecord, "batchNumber" | "expiryDate" | "manufacturedDate"> {
  const number = batchNumberOf(line.batchNumber, line.expiryDate);
  return {
    ...(number ? { batchNumber: number, expiryDate: line.expiryDate || null } : {}),
    // Kept even without a number yet: with the item's shelf life it may still give the expiry.
    ...(line.manufacturedDate ? { manufacturedDate: line.manufacturedDate } : {}),
  };
}

/**
 * G11: an item kept by batch arrives with its batch number, or at least its
 * expiry, which a made day gives through the item's shelf life when none was
 * typed. Settles each line's batch in place; the made day may not come after
 * the expiry.
 */
async function settleBatches(
  lines: Array<Pick<GoodsReceiptLineRecord, "productId" | "batchNumber" | "expiryDate" | "manufacturedDate">>,
  tx: Tx,
  receivedOn: string,
): Promise<void> {
  const ids = [...new Set(lines.map((line) => idOf(line.productId)))];
  const batched = new Map(
    ids.length
      ? (
          await tx
            .select({ _id: products._id, shelfLifeDays: products.shelfLifeDays })
            .from(products)
            .where(and(inArray(products._id, ids), eq(products.trackBatches, true)))
        ).map((row) => [row._id, row.shelfLifeDays] as const)
      : [],
  );
  lines.forEach((line, index) => {
    const productId = idOf(line.productId);
    if (!batched.has(productId)) return;
    const dates = settleBatchDates({ expiry: line.expiryDate, manufactured: line.manufacturedDate }, batched.get(productId));
    const number = line.batchNumber || batchNumberOf("", dates.expiry);
    if (!number) {
      throw new ValidationError({ [`lines.${index}.batchNumber`]: ["Type the batch number or the expiry date: this item is kept by batch"] });
    }
    const problem = batchDatesProblem(dates);
    if (problem) throw new ValidationError({ [`lines.${index}.manufacturedDate`]: [problem] });
    const expired = expiryProblem(dates.expiry, receivedOn);
    if (expired) throw new ValidationError({ [`lines.${index}.expiryDate`]: [expired] });
    line.batchNumber = number;
    line.expiryDate = dates.expiry;
    line.manufacturedDate = dates.manufactured;
  });
}

/** A new receipt and its lines, as rows. */
async function insertReceipt(tx: Tx, doc: Omit<GoodsReceiptRecord, "createdAt" | "updatedAt">): Promise<void> {
  const now = new Date();
  const createdBy = actorColumns(doc.createdBy);
  await tx.insert(goodsReceipts).values({
    _id: doc._id,
    number: doc.number,
    supplierId: doc.supplierId,
    supplierName: doc.supplierName,
    locationId: doc.locationId,
    purchaseOrderId: doc.purchaseOrderId ?? null,
    purchaseOrderNumber: doc.purchaseOrderNumber ?? null,
    receivedAt: doc.receivedAt,
    currency: doc.currency,
    totalValue: doc.totalValue,
    billingStatus: doc.billingStatus,
    supplierReference: doc.supplierReference ?? null,
    note: doc.note ?? null,
    createdByUserId: createdBy.userId,
    createdByName: createdBy.name,
    requestKey: doc.requestKey ?? null,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(goodsReceiptLines).values(
    doc.lines.map((line, position) => ({
      _id: line._id,
      goodsReceiptId: doc._id,
      position,
      purchaseOrderLineId: line.purchaseOrderLineId ? idOf(line.purchaseOrderLineId) : null,
      productId: idOf(line.productId),
      variantId: line.variantId ? idOf(line.variantId) : null,
      productName: line.productName,
      variantName: line.variantName ?? null,
      sku: line.sku ?? null,
      ...unitColumns(line.unit),
      quantity: line.quantity,
      unitCost: line.unitCost,
      taxGroupId: line.taxGroupId ?? null,
      billedQuantity: line.billedQuantity ?? 0,
      returnedQuantity: line.returnedQuantity ?? 0,
      batchNumber: line.batchNumber ?? null,
      expiryDate: line.expiryDate ?? null,
      // A made day belongs to a batch: none without one.
      manufacturedDate: line.batchNumber ? (line.manufacturedDate ?? null) : null,
      ...packColumnsOf(line.pack),
    })),
  );
}

/**
 * CRM 2 P35: the receipt's units of items with serial numbers go on the
 * shelf, one serial each, as each input line named them (its order line's,
 * on a receipt against an order).
 */
async function receiptSerials(
  tx: Tx,
  params: { receiptId: string; locationId: string; lines: readonly GoodsReceiptLineRecord[]; input: ReceiveGoodsInput; order: boolean; userId: string; at: Date },
): Promise<void> {
  const sentFor = (line: GoodsReceiptLineRecord, index: number) =>
    params.order ? params.input.lines.find((entry) => entry.purchaseOrderLineId && idOf(entry.purchaseOrderLineId) === String(line.purchaseOrderLineId)) : params.input.lines[index];
  await receiveSerials(tx, {
    locationId: params.locationId,
    ref: { refType: "receipt", refId: params.receiptId },
    userId: params.userId,
    at: params.at,
    lines: params.lines.map((line, index) => ({
      productId: String(line.productId),
      variantId: line.variantId ? String(line.variantId) : null,
      qty: line.quantity,
      unitCost: line.unitCost,
      refLineId: String(line._id),
      serials: sentFor(line, index)?.serials ?? null,
    })),
  });
}

export async function receiveGoods(input: ReceiveGoodsInput & { requestKey?: string }, actor: PurchasingActor): Promise<GoodsReceiptView> {
  if (!hasPermission(actor.permissions, "purchasing.receive")) throw new AuthorizationError("You cannot receive goods");
  if (input.requestKey) {
    const existing = await receiptByRequestKey(input.requestKey);
    if (existing) return viewReceipt(existing, actor);
  }

  // Goods arrive when they arrive: never on a day still to come.
  await assertNotFuture(input.receivedAt, "receivedAt");
  const settings = await purchasingSettings();
  let order: PurchaseOrderRecord | null = null;
  let supplier: { id: string; name: string };
  let locationId: string;
  // Without an order: the items, read once here (names, units, the tax group the bill starts from).
  let directLines: GoodsReceiptLineRecord[] = [];
  // Posmic CG-37 (D-490): each input line's pack (null: the base unit); the input lines are read in base units below.
  let packsOfInput: Array<LinePack | null> = input.lines.map(() => null);

  if (input.purchaseOrderId) {
    order = await loadPurchaseOrder(input.purchaseOrderId, actor);
    if (!canActOnPurchaseOrder("receive", order, actor.permissions)) {
      throw new ValidationError({ purchaseOrderId: [`A ${order.status.replace("_", " ")} order cannot receive goods`] });
    }
    const seen = new Set<string>();
    input.lines.forEach((line, index) => {
      const lineId = idOf(line.purchaseOrderLineId!);
      if (seen.has(lineId)) throw new ValidationError({ [`lines.${index}.purchaseOrderLineId`]: ["This order line is on the receipt twice"] });
      seen.add(lineId);
    });
    supplier = { id: String(order.supplierId), name: order.supplierName };
    locationId = String(order.locationId);
    await requireStockingBranch(locationId);
    // Posmic CG-37 (D-490): a line may arrive in any pack the item is bought in, whatever the order's; the order's
    // remainder and the receipt's quantity meet in base units.
    const orderLineOf = new Map(order.lines.map((line) => [String(line._id), line]));
    const packs = await readLinePacks(
      input.lines.map((line) => {
        const orderLine = orderLineOf.get(idOf(line.purchaseOrderLineId!));
        return { productId: orderLine?.productId ?? "", variantId: orderLine?.variantId ?? null, packUnitId: line.packUnitId ?? null };
      }),
      "buy",
    );
    const based = input.lines.map((line, index) => {
      const unit = orderLineOf.get(idOf(line.purchaseOrderLineId!))?.unit ?? { decimals: 0, symbol: "pc" };
      return basePurchaseLine(line, packs[index], unit, `lines.${index}`, "unitCost");
    });
    input = { ...input, lines: based.map((entry) => entry.line) };
    packsOfInput = based.map((entry) => entry.pack);
  } else {
    locationId = input.locationId!;
    try {
      assertLocationAccess(actor.scope, locationId);
    } catch {
      throw new AuthorizationError("You can only receive goods at a branch you work at");
    }
    const [found] = await Promise.all([requireSupplier(input.supplierId!, { active: true }), requireStockingBranch(locationId)]);
    supplier = { id: found.id, name: found.name };
    const seen = new Map<string, number>();
    input.lines.forEach((line, index) => {
      // G11: one item may arrive in two batches, on two lines.
      const key = `${idOf(line.productId)}|${line.variantId ? idOf(line.variantId) : ""}|${batchNumberOf(line.batchNumber, line.expiryDate) || (line.manufacturedDate ?? "")}`;
      if (seen.has(key)) throw new ValidationError({ [`lines.${index}.productId`]: [`This item is on line ${(seen.get(key) ?? 0) + 1} already`] });
      seen.set(key, index);
    });
    const tables = await loadTaxTables();
    const items = await readSellableItems(
      input.lines.map((line) => ({ productId: line.productId!, variantId: line.variantId ?? null })),
      { locationId, tables },
    );
    // Posmic CG-37 (D-490): the lines in base units, each pack kept.
    const packs = await readLinePacks(
      input.lines.map((line) => ({ productId: idOf(line.productId!), variantId: line.variantId ? idOf(line.variantId) : null, packUnitId: line.packUnitId ?? null })),
      "buy",
    );
    const based = input.lines.map((line, index) => basePurchaseLine(line, packs[index], items[index]!.unit, `lines.${index}`, "unitCost"));
    input = { ...input, lines: based.map((entry) => entry.line) };
    packsOfInput = based.map((entry) => entry.pack);
    directLines = input.lines.map((line, index) => {
      const item = items[index]!;
      if (!item.tracksStock) throw new ValidationError({ [`lines.${index}.productId`]: ["This product does not hold stock: bill it as a charge"] });
      const problem = quantityProblem(line.quantity, item.unit.decimals);
      if (problem) throw new ValidationError({ [`lines.${index}.quantity`]: [problem] });
      return {
        _id: newId(),
        productId: idOf(item.productId),
        variantId: item.variantId ? idOf(item.variantId) : null,
        productName: item.productName,
        ...(item.variantName ? { variantName: item.variantName } : {}),
        ...(item.sku ? { sku: item.sku } : {}),
        unit: { name: item.unit.name, symbol: item.unit.symbol, decimals: item.unit.decimals },
        quantity: roundQuantity(line.quantity),
        unitCost: roundCost(line.unitCost!),
        taxGroupId: item.taxGroup?.id ?? null,
        billedQuantity: 0,
        returnedQuantity: 0,
        ...batchFields(line),
        ...(packsOfInput[index] ? { pack: packsOfInput[index]! } : {}),
      };
    });
  }

  const number = await nextDocumentNumberFor("grn", { seedFrom: { column: goodsReceipts.number }, locationId: locationId });
  const receiptId = newId();
  const receivedAt = input.receivedAt ?? new Date();

  let outcome: { saved: GoodsReceiptRecord; ledger: StockLedgerResult };
  try {
    outcome = await inStockTransaction("purchasing.goods_receipt", async (tx) => {
      let lines = directLines;
      if (order) {
        // The order as this transaction sees it: a receipt landing meanwhile conflicts and runs this again.
        const current = await readPurchaseOrder(order._id, tx);
        if (!current || !canActOnPurchaseOrder("receive", current, actor.permissions)) {
          throw new ConflictError("This order is no longer open for goods; reload it");
        }
        const byId = new Map(current.lines.map((line) => [String(line._id), line]));
        let plan: ReturnType<typeof planOrderReceipt>;
        try {
          plan = planOrderReceipt(
            current.lines.map((line) => ({ id: String(line._id), quantity: line.quantity, receivedQuantity: line.receivedQuantity })),
            input.lines.map((line) => ({ lineId: idOf(line.purchaseOrderLineId!), quantity: line.quantity })),
          );
        } catch (error) {
          throw asValidationError(error);
        }
        const inputByLine = new Map(input.lines.map((line, index) => [idOf(line.purchaseOrderLineId!), { line, index }]));
        lines = plan.lines.map(({ lineId, quantity }) => {
          const orderLine = byId.get(lineId)!;
          const { line, index } = inputByLine.get(lineId)!;
          const problem = quantityProblem(quantity, orderLine.unit?.decimals ?? 0);
          if (problem) throw new ValidationError({ [`lines.${index}.quantity`]: [problem] });
          // The order's cost net of tax, unless what arrived was costed differently.
          const netOrderCost = orderLine.quantity > 0 ? roundCost((orderLine.tax?.taxable ?? orderLine.unitCost * orderLine.quantity) / orderLine.quantity) : 0;
          return {
            _id: newId(),
            purchaseOrderLineId: orderLine._id,
            productId: orderLine.productId,
            variantId: orderLine.variantId ?? null,
            productName: orderLine.productName,
            ...(orderLine.variantName ? { variantName: orderLine.variantName } : {}),
            ...(orderLine.sku ? { sku: orderLine.sku } : {}),
            unit: orderLine.unit,
            quantity,
            unitCost: line.unitCost === undefined ? netOrderCost : roundCost(line.unitCost),
            taxGroupId: orderLine.tax?.groupId ?? null,
            billedQuantity: 0,
            returnedQuantity: 0,
            ...batchFields(line),
            ...(packsOfInput[index] ? { pack: packsOfInput[index]! } : {}),
          };
        });
        const [claimed] = await tx
          .update(purchaseOrders)
          .set({ status: plan.status, events: appendOrderEvents([newOrderEvent("received", actor, { goodsReceiptId: receiptId, goodsReceiptNumber: number })]) })
          .where(and(eq(purchaseOrders._id, current._id), eq(purchaseOrders.status, current.status)))
          .returning({ _id: purchaseOrders._id });
        if (!claimed) throw new ConflictError("This order was changed by someone else. Reload it and try again.");
        await setReceivedQuantities(
          tx,
          plan.received,
          plan.lines.map(({ lineId }) => lineId),
        );
      }

      const receivedOn = input.receivedOn ?? await inventoryToday(receivedAt);
      await settleBatches(lines, tx, receivedOn);
      const totalValue = quantizeToCurrency(
        lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0),
        settings.currency,
      );
      const doc: Omit<GoodsReceiptRecord, "createdAt" | "updatedAt"> = {
        _id: receiptId,
        number,
        supplierId: idOf(supplier.id),
        supplierName: supplier.name,
        locationId: idOf(locationId),
        purchaseOrderId: order ? order._id : null,
        ...(order ? { purchaseOrderNumber: order.number } : {}),
        receivedAt,
        currency: settings.currency,
        lines,
        totalValue,
        billingStatus: "unbilled",
        ...(input.supplierReference ? { supplierReference: input.supplierReference } : {}),
        ...(input.note ? { note: input.note } : {}),
        createdBy: actorRef(actor),
        status: "posted",
        ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      };
      checkGoodsReceipt(doc);
      await insertReceipt(tx, doc);

      const ledger = await applyStockMovements(
        lines.map((line) => ({
          productId: String(line.productId),
          variantId: line.variantId ? String(line.variantId) : null,
          locationId,
          qty: line.quantity,
          kind: "purchase_receipt" as const,
          unitCost: line.unitCost,
          ref: String(line._id),
          ...(line.batchNumber
            ? { batches: [{ number: line.batchNumber, expiry: line.expiryDate ?? null, manufactured: line.manufacturedDate ?? null, qty: line.quantity }] }
            : {}),
        })),
        {
          key: `goods_receipt:${receiptId}`,
          actor: { userId: actor.userId, name: actor.name },
          source: { kind: "goods_receipt", id: String(receiptId), number },
          reason: order ? `Received on ${order.number}` : "Received without an order",
          at: receivedAt,
          tx,
        },
      );
      await receiptSerials(tx, { receiptId, locationId, lines, input, order: Boolean(order), userId: actor.userId, at: receivedAt });
      return { saved: (await readGoodsReceipt(receiptId, tx))!, ledger };
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await receiptByRequestKey(input.requestKey);
      if (winner) return viewReceipt(winner, actor);
    }
    throw error;
  }

  await outcome.ledger.afterCommit();
  // accounting: grn
  await postGoodsReceiptSafely(outcome.saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "purchase",
    resourceId: String(outcome.saved._id),
    resourceName: outcome.saved.number,
    changes: {
      summary: `Received ${outcome.saved.number} from ${outcome.saved.supplierName}${order ? ` on ${order.number}` : ""}`,
      after: { kind: "goods_receipt", lines: outcome.saved.lines.length, totalValue: outcome.saved.totalValue },
    },
  });
  return viewReceipt(outcome.saved, actor);
}

// ---------------------------------------------------------------------------
// Reverse (a receipt entered by mistake)
// ---------------------------------------------------------------------------

/**
 * Undoes a goods receipt entered by mistake (the wrong quantity, supplier or
 * branch), while nothing on it is billed or returned. In one transaction: the
 * receipt is claimed (a compare-and-set on what made it reversible, so a bill
 * or a return landing meanwhile wins or loses cleanly), its order's lines get
 * back what it brought (the order re-opens, unless it was closed), and its
 * units leave stock through the ledger (`purchase_return` movements under
 * the receipt; refused if the branch no longer holds them, unless Settings →
 * Inventory allows). The books get its reversal at what the units were worth
 * in stock as they left. Once only; a second call answers the reversed
 * receipt. Needs `accounting.reverse` and the receipt's branch.
 */
export async function reverseGoodsReceipt(id: string, input: { reason: string }, actor: PurchasingActor): Promise<GoodsReceiptView> {
  if (!hasPermission(actor.permissions, RECEIPT_REVERSAL_PERMISSION)) throw new AuthorizationError("You cannot reverse goods receipts");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the receipt is reversed"] });
  const current = await loadGoodsReceipt(id, actor);
  if (current.status === "reversed") return viewReceipt(current, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("You can only reverse receipts at a branch you work at");
  }
  const refusal = receiptReversalRefusal(current);
  if (refusal) throw new ConflictError(refusal);
  const now = new Date();
  const ledgerKey = `goods_receipt_reversal:${current._id}`;
  const reversedBy = actorColumns(actorRef(actor));

  const outcome = await inStockTransaction("purchasing.goods_receipt.reverse", async (tx) => {
    const [claimedRow] = await tx
      .update(goodsReceipts)
      .set({ status: "reversed", reversedAt: now, reversedByUserId: reversedBy.userId, reversedByName: reversedBy.name, reversalReason: reason })
      .where(
        and(
          eq(goodsReceipts._id, current._id),
          ne(goodsReceipts.status, "reversed"),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(goodsReceiptLines)
              .where(
                and(
                  eq(goodsReceiptLines.goodsReceiptId, goodsReceipts._id),
                  or(gt(goodsReceiptLines.billedQuantity, 0), gt(goodsReceiptLines.returnedQuantity, 0)),
                ),
              ),
          ),
        ),
      )
      .returning({ _id: goodsReceipts._id });
    if (!claimedRow) return null;
    const claimed = (await readGoodsReceipt(claimedRow._id, tx))!;

    // The order: what the receipt brought is due again.
    if (claimed.purchaseOrderId) {
      const order = await readPurchaseOrder(claimed.purchaseOrderId, tx);
      if (!order) throw new ConflictError("The order this receipt arrived on is missing");
      const brought = claimed.lines
        .filter((line) => line.purchaseOrderLineId)
        .map((line) => ({ lineId: String(line.purchaseOrderLineId), quantity: line.quantity }));
      let plan: ReturnType<typeof planReceiptReversal>;
      try {
        plan = planReceiptReversal(
          { status: order.status, lines: order.lines.map((line) => ({ id: String(line._id), quantity: line.quantity, receivedQuantity: line.receivedQuantity })) },
          brought,
        );
      } catch (error) {
        throw new ConflictError(error instanceof Error ? error.message : String(error));
      }
      const [updated] = await tx
        .update(purchaseOrders)
        .set({
          status: plan.status,
          events: appendOrderEvents([newOrderEvent("receipt_reversed", actor, { goodsReceiptId: claimed._id, goodsReceiptNumber: claimed.number, note: reason })]),
        })
        .where(and(eq(purchaseOrders._id, order._id), eq(purchaseOrders.status, order.status)))
        .returning({ _id: purchaseOrders._id });
      if (!updated) throw new ConflictError("This order was changed by someone else. Reload it and try again.");
      await setReceivedQuantities(
        tx,
        plan.received,
        brought.map((row) => row.lineId),
      );
    }

    // The units leave stock, at what they are worth there now (the branch's average).
    const ledger = await applyStockMovements(
      claimed.lines.map((line) => ({
        productId: String(line.productId),
        variantId: line.variantId ? String(line.variantId) : null,
        locationId: String(claimed.locationId),
        qty: -line.quantity,
        kind: "purchase_return" as const,
        ref: String(line._id),
        // G11: out of the batch it came in, as far as that batch still holds.
        ...(line.batchNumber ? { batches: [{ number: line.batchNumber, qty: line.quantity }] } : {}),
      })),
      {
        key: ledgerKey,
        actor: { userId: actor.userId, name: actor.name },
        source: { kind: "goods_receipt", id: String(claimed._id), number: claimed.number },
        reason: `Receipt ${claimed.number} reversed: ${reason}`,
        at: now,
        tx,
      },
    );
    if (ledger.skipped.length > 0) {
      // A product that stopped holding stock since: its units are gone from the ledger already.
      throw new ValidationError({ [`lines.${ledger.skipped[0]!.index}`]: ["This product no longer holds stock: the receipt cannot be reversed"] });
    }
    // CRM 2 P35: the units with serial numbers it brought leave as they came.
    await reverseReceiptSerials(tx, { receiptId: claimed._id, locationId: String(claimed.locationId), userId: actor.userId, reason });
    const stockCost = new Map(ledger.lines.map((row) => [String(row.key ?? ""), row.unitCost]));
    let stockValue = 0;
    for (const line of claimed.lines) {
      const cost = stockCost.get(`${ledgerKey}:${String(line._id)}`) ?? line.unitCost;
      await tx.update(goodsReceiptLines).set({ reversedUnitCost: cost }).where(eq(goodsReceiptLines._id, line._id));
      stockValue += quantizeToCurrency(line.quantity * cost, claimed.currency);
    }
    await tx
      .update(goodsReceipts)
      .set({ reversedStockValue: quantizeToCurrency(stockValue, claimed.currency) })
      .where(eq(goodsReceipts._id, claimed._id));
    return { saved: (await readGoodsReceipt(claimed._id, tx))!, ledger };
  });
  if (!outcome) {
    // Someone else got there first: reversed it, or billed or returned some of it meanwhile.
    const fresh = await loadGoodsReceipt(id, actor);
    if (fresh.status === "reversed") return viewReceipt(fresh, actor);
    throw new ConflictError(receiptReversalRefusal(fresh) ?? "This receipt was changed by someone else. Reload it and try again.");
  }

  await outcome.ledger.afterCommit();
  // accounting: grn (reversed: Dr GRNI at the receipt's cost / Cr inventory at the stock's, the difference to price variance)
  await postGoodsReceiptSafely(outcome.saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "purchase",
    resourceId: String(outcome.saved._id),
    resourceName: outcome.saved.number,
    changes: {
      before: { status: "posted" },
      after: { status: "reversed" },
      summary: `Reversed goods receipt ${outcome.saved.number} from ${outcome.saved.supplierName}${outcome.saved.purchaseOrderNumber ? ` on ${outcome.saved.purchaseOrderNumber}` : ""}: ${reason}`,
    },
  });
  return viewReceipt(outcome.saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getGoodsReceipt(id: string, viewer: PurchasingViewer): Promise<GoodsReceiptView> {
  return viewReceipt(await loadGoodsReceipt(id, viewer), viewer);
}

/** The receipts the list's filters ask for, at the viewer's branches: the list and its export read the same set. */
export async function goodsReceiptListFilter(
  query: Pick<GoodsReceiptListQuery, "billing" | "supplierId" | "purchaseOrderId" | "search" | "location" | "date">,
  viewer: PurchasingViewer,
): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    branchCondition(viewer, goodsReceipts.locationId, query.location),
    withinWindow(goodsReceipts.receivedAt, await inventoryDateWindow(query.date)),
  ];
  if (query.billing === "open") conditions.push(inArray(goodsReceipts.billingStatus, ["unbilled", "partially_billed"]));
  else if (query.billing !== "all") conditions.push(eq(goodsReceipts.billingStatus, query.billing));
  // A reversed receipt has nothing to bill: only "all" lists it.
  if (query.billing !== "all") conditions.push(ne(goodsReceipts.status, "reversed"));
  if (query.supplierId) conditions.push(eq(goodsReceipts.supplierId, idOf(query.supplierId)));
  if (query.purchaseOrderId) conditions.push(eq(goodsReceipts.purchaseOrderId, idOf(query.purchaseOrderId)));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(
      or(
        ilike(goodsReceipts.number, pattern),
        ilike(goodsReceipts.supplierName, pattern),
        ilike(goodsReceipts.purchaseOrderNumber, pattern),
        ilike(goodsReceipts.supplierReference, pattern),
      ),
    );
  }
  return and(...conditions);
}

/** The columns a list row and an export row read, with the lines counted and their units summed. */
export const RECEIPT_LIST_COLUMNS = {
  _id: goodsReceipts._id,
  number: goodsReceipts.number,
  supplierId: goodsReceipts.supplierId,
  supplierName: goodsReceipts.supplierName,
  supplierReference: goodsReceipts.supplierReference,
  locationId: goodsReceipts.locationId,
  purchaseOrderId: goodsReceipts.purchaseOrderId,
  purchaseOrderNumber: goodsReceipts.purchaseOrderNumber,
  receivedAt: goodsReceipts.receivedAt,
  totalValue: goodsReceipts.totalValue,
  currency: goodsReceipts.currency,
  billingStatus: goodsReceipts.billingStatus,
  status: goodsReceipts.status,
  createdByName: goodsReceipts.createdByName,
  createdAt: goodsReceipts.createdAt,
  note: goodsReceipts.note,
  lineCount: sql<number>`(select count(*)::int from ${goodsReceiptLines} where ${goodsReceiptLines.goodsReceiptId} = ${goodsReceipts._id})`,
  units: sql<string>`(select coalesce(sum(${goodsReceiptLines.quantity}), 0) from ${goodsReceiptLines} where ${goodsReceiptLines.goodsReceiptId} = ${goodsReceipts._id})`.mapWith(
    parseNumeric,
  ),
};

export async function listGoodsReceipts(query: GoodsReceiptListQuery, viewer: PurchasingViewer): Promise<ListResult<GoodsReceiptListRow>> {
  const where = await goodsReceiptListFilter(query, viewer);
  const [docs, [{ total }]] = await Promise.all([
    db
      .select(RECEIPT_LIST_COLUMNS)
      .from(goodsReceipts)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(goodsReceipts.number), supplier: naturalSortKey(goodsReceipts.supplierName), value: goodsReceipts.totalValue, receivedAt: goodsReceipts.receivedAt },
          [desc(goodsReceipts.receivedAt), desc(goodsReceipts._id)],
        ),
      )
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(goodsReceipts).where(where) as Promise<Array<{ total: number }>>,
  ]);
  const names = await locationNames(docs.map((doc) => doc.locationId));
  const rows = docs.map(
    (doc): GoodsReceiptListRow => ({
      id: doc._id,
      number: doc.number,
      supplier: { id: doc.supplierId, name: doc.supplierName },
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      ...(doc.purchaseOrderId ? { purchaseOrder: { id: doc.purchaseOrderId, number: doc.purchaseOrderNumber ?? "" } } : {}),
      receivedAt: doc.receivedAt.toISOString(),
      lines: doc.lineCount,
      units: roundQuantity(doc.units),
      totalValue: doc.totalValue,
      currency: doc.currency,
      billingStatus: doc.billingStatus,
      status: doc.status === "reversed" ? "reversed" : "posted",
      ...(doc.supplierReference ? { supplierReference: doc.supplierReference } : {}),
    }),
  );
  return listResult(rows, query.page, query.limit, total);
}

/** What a supplier can still be billed for at a branch, oldest receipt first: the bill form's goods. */
export async function billableReceiptLines(
  query: z.infer<typeof BillableQuerySchema>,
  viewer: PurchasingViewer,
): Promise<BillableReceiptLineRow[]> {
  assertVisible(viewer, query.locationId, "Branch");
  const receipts = await readGoodsReceipts(
    db,
    and(
      eq(goodsReceipts.supplierId, idOf(query.supplierId)),
      eq(goodsReceipts.locationId, idOf(query.locationId)),
      inArray(goodsReceipts.billingStatus, ["unbilled", "partially_billed"]),
      ne(goodsReceipts.status, "reversed"),
    ),
    { orderBy: [asc(goodsReceipts.receivedAt), asc(goodsReceipts._id)], limit: 200 },
  );
  const tables = await loadTaxTables();
  // Posmic CG-37 (D-490): each item's buying packs, for the bill's unit picker.
  const packs = await buyPacksOf(receipts.flatMap((receipt) => receipt.lines.map((line) => ({ productId: String(line.productId), variantId: line.variantId ? String(line.variantId) : null }))));
  return receipts.flatMap((receipt) =>
    receipt.lines
      .filter((line) => billableQuantity(line) > 0)
      .map((line): BillableReceiptLineRow => {
        const group = line.taxGroupId ? taxGroupFrom(tables, line.taxGroupId) : null;
        return {
          goodsReceiptId: String(receipt._id),
          goodsReceiptNumber: receipt.number,
          receivedAt: receipt.receivedAt.toISOString(),
          ...(receipt.purchaseOrderNumber ? { purchaseOrderNumber: receipt.purchaseOrderNumber } : {}),
          lineId: String(line._id),
          productId: String(line.productId),
          variantId: line.variantId ? String(line.variantId) : null,
          name: lineName(line),
          ...(line.sku ? { sku: line.sku } : {}),
          unit: { name: line.unit?.name ?? "Piece", symbol: line.unit?.symbol ?? "pc", decimals: line.unit?.decimals ?? 0 },
          billableQuantity: billableQuantity(line),
          unitCost: line.unitCost,
          taxGroupId: group ? group.id : null,
          ...(group ? { taxGroupName: group.name } : {}),
          ...(packs.get(`${String(line.productId)}|${line.variantId ? String(line.variantId) : ""}`) ? { packs: packs.get(`${String(line.productId)}|${line.variantId ? String(line.variantId) : ""}`)! } : {}),
          ...(line.pack ? { receivedPack: line.pack } : {}),
        };
      }),
  );
}
