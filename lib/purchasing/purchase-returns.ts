import "server-only";

import { and, asc, count, desc, eq, gt, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { allocationBatchOf } from "@/lib/accounting/money-docs";
import { postPurchaseReturnSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
// Posmic CG-37 (D-490): a line sent back in a pack (a carton of 24): the base units leave stock.
import type { LinePack } from "@/lib/pack-units/pack-unit-rules";
import { basePurchaseLine, packColumnsOf, readLinePacks } from "@/lib/pack-units/pack-unit-lines";
import { newId } from "@/lib/ids";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import { idOf, withinWindow } from "@/lib/inventory/stock-db";
import { listOrder, naturalSortKey } from "@/lib/pg/list-order";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { takeSerials } from "@/lib/inventory/serials";
import { roundQuantity } from "@/lib/inventory/stock-math";
import type { StockLedgerResult } from "@/lib/inventory/stock-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import {
  goodsReceiptLines,
  goodsReceipts,
  purchaseReturnApplications,
  purchaseReturnBilledParts,
  purchaseReturnLines,
  purchaseReturnRefunds,
  purchaseReturns,
  supplierBillCredits,
  supplierBillLines,
  supplierBills,
} from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Tx } from "@/lib/pg/transaction";
import { billPaymentState, receiptBillingStatus } from "@/lib/purchasing/bill-rules";
import { loadGoodsReceipt } from "@/lib/purchasing/goods-receipts";
import { autoAllocate, planAllocations, type AllocationPlan, type OpenBill } from "@/lib/purchasing/payment-allocation";
import {
  actorColumns,
  nextPosition,
  readGoodsReceipt,
  readPurchaseReturn,
  readSupplierBills,
  refundColumns,
  unitColumns,
  type PurchaseReturnApplicationRecord,
  type PurchaseReturnLineRecord,
  type PurchaseReturnRecord,
} from "@/lib/purchasing/purchase-records";
import { requestKeyOf, type PurchasingActor, type PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import {
  actorRef,
  asValidationError,
  assertNotFuture,
  assertVisible,
  branchCondition,
  dayOf,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  purchasingSettings,
} from "@/lib/purchasing/purchasing-context";
import type {
  ApplyReturnCreditInput,
  CreatePurchaseReturnInput,
  PurchaseReturnListQuery,
  RecordSupplierRefundInput,
} from "@/lib/purchasing/purchasing-schemas";
import { buildSupplierRefund, SUPPLIER_REFUND_PERMISSION, supplierRefundView, type SupplierRefundView } from "@/lib/purchasing/supplier-refunds";
import { applyCreditsToBills, creditBilledUnits, splitReturnQuantity, type BilledCreditPart } from "@/lib/purchasing/return-rules";
import type { PurchaseReturnReason } from "@/lib/purchasing/purchase-statuses";
import { checkPurchaseReturn } from "@/lib/purchasing/purchase-validation";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { adjustSupplierPayable } from "@/lib/suppliers/supplier-balances";

/**
 * Purchase returns (debit notes): goods sent back to a supplier against the
 * receipt they came on. In one transaction: the units leave stock through the
 * ledger (`purchase_return`, key `purchase_return:<id>`; refused if the branch
 * no longer holds them, unless Settings → Inventory allows), the receipt's
 * returned quantities move, units already billed are credited against their
 * bills (latest first, lib/purchasing/return-rules.ts) and taken off those
 * bills' dues, and the supplier's payable comes down by the billed part.
 * A return does not reopen the order the goods came on.
 *
 * The credit no bill took (`unappliedCredit`) is settled later: taken off
 * another open bill of the supplier (`applyPurchaseReturnCredit`, no money
 * moves, the bill's due comes down), or paid back by the supplier
 * (`recordPurchaseReturnRefund`, into a cash or bank account; the supplier's
 * payable goes back up by it). Either is a compare-and-set on the credit
 * left, and the caller's key makes a retry change nothing.
 *
 * On PostgreSQL a return is a `purchase_returns` row with its lines (and
 * their billed parts), applications and refunds in child tables
 * (lib/purchasing/purchase-records.ts). Its row is written before the bills'
 * credit rows that name it (a foreign key).
 */

export interface PurchaseReturnLineView {
  id: string;
  goodsReceiptLineId: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  unit: { name: string; symbol: string; decimals: number };
  quantity: number;
  unitCost: number;
  stockUnitCost?: number;
  fromUnbilledQuantity: number;
  fromBilledQuantity: number;
  unbilledValue: number;
  billed: Array<{ billId: string; billNumber: string; quantity: number; taxable: number; tax: number; total: number }>;
  /** Posmic CG-37 (D-490): sent back in a pack: `quantity` stays the base unit's. */
  pack?: LinePack;
}

export interface PurchaseReturnView {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  goodsReceipt: { id: string; number: string };
  returnedAt: string;
  reason: PurchaseReturnReason;
  currency: string;
  lines: PurchaseReturnLineView[];
  totalValue: number;
  unbilledValue: number;
  billedTaxable: number;
  billedTax: number;
  payableCredit: number;
  /** `at`/`by` on a credit taken off a bill after the return was made. */
  appliedToBills: Array<{ billId: string; billNumber: string; amount: number; at?: string; by?: string; later: boolean }>;
  unappliedCredit: number;
  refunds: SupplierRefundView[];
  refundedAmount: number;
  note?: string;
  createdBy?: string;
  /** What this viewer may do with the credit still left. */
  can: { applyCredit: boolean; refund: boolean };
  createdAt: string;
}

export interface PurchaseReturnListRow {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  location: { id: string; name: string };
  goodsReceipt: { id: string; number: string };
  returnedAt: string;
  reason: PurchaseReturnReason;
  units: number;
  totalValue: number;
  payableCredit: number;
  currency: string;
}

function lineView(line: PurchaseReturnLineRecord): PurchaseReturnLineView {
  return {
    id: String(line._id),
    goodsReceiptLineId: String(line.goodsReceiptLineId),
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    name: line.variantName ? `${line.productName} / ${line.variantName}` : line.productName,
    ...(line.sku ? { sku: line.sku } : {}),
    unit: { name: line.unit?.name ?? "Piece", symbol: line.unit?.symbol ?? "pc", decimals: line.unit?.decimals ?? 0 },
    quantity: line.quantity,
    unitCost: line.unitCost,
    ...(line.stockUnitCost !== undefined && line.stockUnitCost !== null ? { stockUnitCost: line.stockUnitCost } : {}),
    fromUnbilledQuantity: line.fromUnbilledQuantity ?? 0,
    fromBilledQuantity: line.fromBilledQuantity ?? 0,
    unbilledValue: line.unbilledValue ?? 0,
    billed: (line.billed ?? []).map((part) => ({
      billId: String(part.billId),
      billNumber: part.billNumber,
      quantity: part.quantity,
      taxable: part.taxable,
      tax: part.tax,
      total: part.total,
    })),
    // Posmic CG-37 (D-490): sent back in a pack; `quantity` stays the base unit's.
    ...(line.pack ? { pack: line.pack } : {}),
  };
}

async function viewReturn(doc: PurchaseReturnRecord, viewer: PurchasingViewer): Promise<PurchaseReturnView> {
  const names = await locationNames([doc.locationId]);
  const left = (doc.unappliedCredit ?? 0) > 0 && hasPermission(viewer.permissions, SUPPLIER_REFUND_PERMISSION);
  return {
    id: String(doc._id),
    number: doc.number,
    supplier: { id: String(doc.supplierId), name: doc.supplierName },
    location: { id: String(doc.locationId), name: names.get(String(doc.locationId)) ?? "" },
    goodsReceipt: { id: String(doc.goodsReceiptId), number: doc.goodsReceiptNumber },
    returnedAt: doc.returnedAt.toISOString(),
    reason: doc.reason,
    currency: doc.currency,
    lines: doc.lines.map(lineView),
    totalValue: doc.totalValue,
    unbilledValue: doc.unbilledValue,
    billedTaxable: doc.billedTaxable,
    billedTax: doc.billedTax,
    payableCredit: doc.payableCredit,
    appliedToBills: (doc.appliedToBills ?? []).map((row) => ({
      billId: String(row.billId),
      billNumber: row.billNumber,
      amount: row.amount,
      ...(row.at ? { at: row.at.toISOString() } : {}),
      ...(row.by?.name ? { by: row.by.name } : {}),
      later: Boolean(row.batch && row.batch !== "return"),
    })),
    unappliedCredit: doc.unappliedCredit ?? 0,
    refunds: (doc.refunds ?? []).map(supplierRefundView),
    refundedAmount: doc.refundedAmount ?? 0,
    ...(doc.note ? { note: doc.note } : {}),
    ...(doc.createdBy?.name ? { createdBy: doc.createdBy.name } : {}),
    can: {
      applyCredit: left,
      // The money comes into the return's branch: the viewer works there.
      refund: left && (viewer.scope.locationIds === null || viewer.scope.locationIds.includes(String(doc.locationId))),
    },
    createdAt: doc.createdAt.toISOString(),
  };
}

/** The return, if this viewer may see its branch (404 otherwise). */
export async function loadPurchaseReturn(id: string, viewer: PurchasingViewer): Promise<PurchaseReturnRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Purchase return");
  const doc = await readPurchaseReturn(id);
  if (!doc) throw new NotFoundError("Purchase return");
  assertVisible(viewer, doc.locationId, "Purchase return");
  return doc;
}

/** The return a request key made, if any. */
async function returnByRequestKey(requestKey: string): Promise<PurchaseReturnRecord | null> {
  const [row] = await db.select({ _id: purchaseReturns._id }).from(purchaseReturns).where(eq(purchaseReturns.requestKey, requestKey)).limit(1);
  return row ? readPurchaseReturn(row._id) : null;
}

/** A credit taken off a bill, listed on it (`supplier_bill_credits`), after the ones it has. */
async function insertBillCredit(tx: Tx, billId: string, credit: { purchaseReturnId: string; purchaseReturnNumber: string; amount: number; at: Date }): Promise<void> {
  await tx.insert(supplierBillCredits).values({
    _id: newId(),
    supplierBillId: billId,
    position: nextPosition(supplierBillCredits, supplierBillCredits.position, supplierBillCredits.supplierBillId, billId),
    purchaseReturnId: credit.purchaseReturnId,
    purchaseReturnNumber: credit.purchaseReturnNumber,
    amount: credit.amount,
    at: credit.at,
  });
}

/** Applications of a return's credit appended to `purchase_return_applications`, after the ones it has. */
async function insertApplications(tx: Tx, returnId: string, after: number, rows: readonly PurchaseReturnApplicationRecord[]): Promise<void> {
  if (rows.length === 0) return;
  await tx.insert(purchaseReturnApplications).values(
    rows.map((row, index) => {
      const by = actorColumns(row.by);
      return {
        _id: newId(),
        purchaseReturnId: returnId,
        position: after + index,
        billId: idOf(row.billId),
        billNumber: row.billNumber,
        amount: row.amount,
        at: row.at ?? null,
        batch: row.batch ?? null,
        locationId: row.locationId ? idOf(row.locationId) : null,
        byUserId: by.userId,
        byName: by.name,
      };
    }),
  );
}

/** A new return, its lines with their billed parts, and the credit it took off bills, as rows. */
async function insertReturn(tx: Tx, doc: Omit<PurchaseReturnRecord, "createdAt" | "updatedAt">): Promise<void> {
  const now = new Date();
  const createdBy = actorColumns(doc.createdBy);
  await tx.insert(purchaseReturns).values({
    _id: doc._id,
    number: doc.number,
    supplierId: doc.supplierId,
    supplierName: doc.supplierName,
    locationId: doc.locationId,
    goodsReceiptId: doc.goodsReceiptId,
    goodsReceiptNumber: doc.goodsReceiptNumber,
    returnedAt: doc.returnedAt,
    reason: doc.reason,
    currency: doc.currency,
    totalValue: doc.totalValue,
    unbilledValue: doc.unbilledValue,
    billedTaxable: doc.billedTaxable,
    billedTax: doc.billedTax,
    reverseChargeTax: doc.reverseChargeTax ?? 0,
    payableCredit: doc.payableCredit,
    unappliedCredit: doc.unappliedCredit,
    refundedAmount: doc.refundedAmount,
    creditKeys: doc.creditKeys,
    note: doc.note ?? null,
    createdByUserId: createdBy.userId,
    createdByName: createdBy.name,
    requestKey: doc.requestKey ?? null,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(purchaseReturnLines).values(
    doc.lines.map((line, position) => ({
      _id: line._id,
      purchaseReturnId: doc._id,
      position,
      goodsReceiptLineId: idOf(line.goodsReceiptLineId),
      productId: idOf(line.productId),
      variantId: line.variantId ? idOf(line.variantId) : null,
      productName: line.productName,
      variantName: line.variantName ?? null,
      sku: line.sku ?? null,
      ...unitColumns(line.unit),
      quantity: line.quantity,
      unitCost: line.unitCost,
      stockUnitCost: line.stockUnitCost ?? null,
      fromUnbilledQuantity: line.fromUnbilledQuantity,
      fromBilledQuantity: line.fromBilledQuantity,
      unbilledValue: line.unbilledValue,
      ...packColumnsOf(line.pack),
    })),
  );
  const parts = doc.lines.flatMap((line) =>
    line.billed.map((part, position) => ({
      _id: newId(),
      purchaseReturnLineId: line._id,
      position,
      billId: idOf(part.billId),
      billNumber: part.billNumber,
      billLineId: idOf(part.billLineId),
      quantity: part.quantity,
      unitTaxable: part.unitTaxable,
      taxable: part.taxable,
      tax: part.tax,
      total: part.total,
    })),
  );
  if (parts.length > 0) await tx.insert(purchaseReturnBilledParts).values(parts);
  await insertApplications(tx, doc._id, 0, doc.appliedToBills);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createPurchaseReturn(
  input: CreatePurchaseReturnInput & { requestKey?: string },
  actor: PurchasingActor,
): Promise<PurchaseReturnView> {
  if (!hasPermission(actor.permissions, "purchasing.return")) throw new AuthorizationError("You cannot return goods to suppliers");
  if (input.requestKey) {
    const existing = await returnByRequestKey(input.requestKey);
    if (existing) return viewReturn(existing, actor);
  }
  const receipt = await loadGoodsReceipt(input.goodsReceiptId, actor);
  // Goods go back after they arrived, and never on a day still to come.
  await assertNotFuture(input.returnedAt, "returnedAt");
  if (input.returnedAt && dayOf(input.returnedAt) < dayOf(receipt.receivedAt)) {
    throw new ValidationError({ returnedAt: [`A return cannot be dated before its goods arrived (${dayOf(receipt.receivedAt)})`] });
  }
  const settings = await purchasingSettings();
  const q = (value: number) => quantizeToCurrency(value, settings.currency);

  // Posmic CG-37 (D-490): a line may go back in any pack the item is bought in; from here on in base units. A
  // receipt line named once keeps its pack; named on two lines, they count together in base units, without one.
  const receiptLineOf = new Map(receipt.lines.map((line) => [String(line._id), line]));
  const returnPacks = await readLinePacks(
    input.lines.map((line) => {
      const received = receiptLineOf.get(idOf(line.goodsReceiptLineId));
      return { productId: received?.productId ?? "", variantId: received?.variantId ?? null, packUnitId: line.packUnitId ?? null };
    }),
    "buy",
  );
  const basedReturn = input.lines.map((line, index) =>
    basePurchaseLine(line, returnPacks[index], receiptLineOf.get(idOf(line.goodsReceiptLineId))?.unit ?? { decimals: 6, symbol: "" }, `lines.${index}`),
  );
  input = { ...input, lines: basedReturn.map((entry) => entry.line) };
  const namedTimes = new Map<string, number>();
  for (const line of input.lines) namedTimes.set(idOf(line.goodsReceiptLineId), (namedTimes.get(idOf(line.goodsReceiptLineId)) ?? 0) + 1);
  const packOfReceiptLine = new Map<string, LinePack>();
  input.lines.forEach((line, index) => {
    const pack = basedReturn[index]!.pack;
    if (pack && namedTimes.get(idOf(line.goodsReceiptLineId)) === 1) packOfReceiptLine.set(idOf(line.goodsReceiptLineId), pack);
  });

  // Lines naming the same receipt line count together.
  const requested = new Map<string, { quantity: number; index: number }>();
  input.lines.forEach((line, index) => {
    const lineId = idOf(line.goodsReceiptLineId);
    const entry = requested.get(lineId);
    requested.set(lineId, { quantity: roundQuantity((entry?.quantity ?? 0) + line.quantity), index: entry?.index ?? index });
  });
  for (const [lineId, { quantity, index }] of requested) {
    const line = receipt.lines.find((entry) => String(entry._id) === lineId);
    if (!line) throw new ValidationError({ [`lines.${index}.goodsReceiptLineId`]: ["This line is not on the receipt"] });
    if (!isValidQuantity(quantity, line.unit?.decimals ?? 0)) {
      throw new ValidationError({
        [`lines.${index}.quantity`]: [(line.unit?.decimals ?? 0) === 0 ? "This product is returned in whole units" : `This unit allows up to ${line.unit?.decimals} decimals`],
      });
    }
  }

  const returnId = newId();
  const returnedAt = input.returnedAt ?? new Date();

  let outcome: { saved: PurchaseReturnRecord; ledger: StockLedgerResult };
  try {
    outcome = await inStockTransaction("purchasing.purchase_return", async (tx) => {
      // The receipt and its bills as this transaction sees them: a bill or a return landing meanwhile conflicts and runs this again.
      const current = await readGoodsReceipt(receipt._id, tx);
      if (!current) throw new NotFoundError("Goods receipt");
      if (current.status === "reversed") throw new ValidationError({ goodsReceiptId: ["This goods receipt was reversed: nothing on it can go back"] });
      const number = await nextDocumentNumberFor("purchaseReturn", { seedFrom: { column: purchaseReturns.number }, locationId: String(current.locationId), tx });
      // A void bill billed nothing: its units are unbilled again and it takes no credit.
      const bills = await readSupplierBills(
        tx,
        and(
          ne(supplierBills.status, "void"),
          inArray(
            supplierBills._id,
            tx.select({ id: supplierBillLines.supplierBillId }).from(supplierBillLines).where(inArray(supplierBillLines.goodsReceiptLineId, [...requested.keys()])),
          ),
        ),
        { orderBy: [asc(supplierBills.billDate), asc(supplierBills._id)] },
      );

      const lines: PurchaseReturnLineRecord[] = [];
      const parts: BilledCreditPart[] = [];
      try {
        for (const [lineId, { quantity, index }] of requested) {
          const line = current.lines.find((entry) => String(entry._id) === lineId)!;
          const split = splitReturnQuantity(line, quantity, `lines.${index}.quantity`);
          const billedHere =
            split.fromBilled > 0
              ? creditBilledUnits(
                  bills.flatMap((bill) =>
                    bill.lines
                      .filter((billLine) => String(billLine.goodsReceiptLineId) === lineId)
                      .map((billLine) => ({
                        billId: String(bill._id),
                        billNumber: bill.number,
                        billLineId: String(billLine._id),
                        billDate: bill.billDate,
                        quantity: billLine.quantity,
                        taxable: billLine.taxable,
                        taxAmount: billLine.taxAmount,
                        creditedQuantity: billLine.creditedQuantity,
                        creditedTaxable: billLine.creditedTaxable,
                        creditedTax: billLine.creditedTax,
                        reverseCharge: bill.reverseCharge === true,
                      })),
                  ),
                  split.fromBilled,
                  settings.currency,
                )
              : [];
          parts.push(...billedHere);
          lines.push({
            _id: newId(),
            goodsReceiptLineId: line._id,
            productId: line.productId,
            variantId: line.variantId ?? null,
            productName: line.productName,
            ...(line.variantName ? { variantName: line.variantName } : {}),
            ...(line.sku ? { sku: line.sku } : {}),
            unit: line.unit,
            quantity,
            unitCost: line.unitCost,
            fromUnbilledQuantity: split.fromUnbilled,
            fromBilledQuantity: split.fromBilled,
            unbilledValue: q(split.fromUnbilled * line.unitCost),
            billed: billedHere.map((part) => ({
              billId: part.billId,
              billNumber: part.billNumber,
              billLineId: part.billLineId,
              quantity: part.quantity,
              unitTaxable: part.unitTaxable,
              taxable: part.taxable,
              tax: part.tax,
              total: part.total,
            })),
            ...(packOfReceiptLine.has(lineId) ? { pack: packOfReceiptLine.get(lineId)! } : {}),
          });
        }
      } catch (error) {
        throw asValidationError(error);
      }

      // The units leave stock (G11: out of the batch they came in, as far as it still holds).
      const receiptBatch = new Map(current.lines.map((entry) => [String(entry._id), entry.batchNumber]));
      const ledger = await applyStockMovements(
        lines.map((line) => {
          const batchNumber = receiptBatch.get(String(line.goodsReceiptLineId));
          return {
            productId: String(line.productId),
            variantId: line.variantId ? String(line.variantId) : null,
            locationId: String(current.locationId),
            qty: -line.quantity,
            kind: "purchase_return" as const,
            ref: String(line._id),
            ...(batchNumber ? { batches: [{ number: batchNumber, qty: line.quantity }] } : {}),
          };
        }),
        {
          key: `purchase_return:${returnId}`,
          actor: { userId: actor.userId, name: actor.name },
          source: { kind: "purchase_return", id: String(returnId), number },
          reason: `Returned to ${current.supplierName}`,
          at: returnedAt,
          tx,
        },
      );
      // CRM 2 P35: the units with serial numbers go back, each one the receipt line brought.
      const serialsOf = (lineId: string) => input.lines.filter((entry) => idOf(entry.goodsReceiptLineId) === lineId).flatMap((entry) => entry.serials ?? []);
      await takeSerials(tx, {
        locationId: String(current.locationId),
        ref: { refType: "supplier_return", refId: returnId },
        to: "returned_to_supplier",
        lines: lines.map((line) => ({ productId: String(line.productId), variantId: line.variantId ? String(line.variantId) : null, qty: line.quantity, refLineId: String(line._id), serials: serialsOf(String(line.goodsReceiptLineId)) })),
        broughtBy: { refType: "receipt", refId: String(current._id), refLineIds: (index) => String(lines[index]!.goodsReceiptLineId) },
        userId: actor.userId,
        at: returnedAt,
      });
      const stockCost = new Map(ledger.lines.map((row) => [String(row.key ?? ""), row.unitCost]));
      for (const line of lines) {
        const cost = stockCost.get(`purchase_return:${returnId}:${String(line._id)}`);
        if (cost !== undefined) line.stockUnitCost = cost;
      }

      // The receipt: what went back, and what is left to bill (its row written even when its status stays, so returns and bills of it serialise).
      const returned = new Map(lines.map((line) => [String(line.goodsReceiptLineId), line.quantity]));
      const nextLines = current.lines.map((line) => ({
        ...line,
        returnedQuantity: roundQuantity((line.returnedQuantity ?? 0) + (returned.get(String(line._id)) ?? 0)),
      }));
      await tx.update(goodsReceipts).set({ billingStatus: receiptBillingStatus(nextLines) }).where(eq(goodsReceipts._id, current._id));
      for (const lineId of returned.keys()) {
        await tx
          .update(goodsReceiptLines)
          .set({ returnedQuantity: nextLines.find((line) => String(line._id) === lineId)!.returnedQuantity })
          .where(eq(goodsReceiptLines._id, lineId));
      }

      // What the bills take of the credit, each as far as its due goes.
      const billsById = new Map(bills.map((bill) => [String(bill._id), bill]));
      const creditByBill = new Map<string, number>();
      for (const part of parts) creditByBill.set(part.billId, q((creditByBill.get(part.billId) ?? 0) + part.total));
      const { applied, unapplied } = applyCreditsToBills(
        [...creditByBill.entries()].map(([billId, amount]) => ({ billId, amount })),
        new Map(bills.map((bill) => [String(bill._id), { dueAmount: bill.dueAmount }])),
        settings.currency,
      );

      const billedTaxable = q(parts.reduce((sum, part) => sum + part.taxable, 0));
      const billedTax = q(parts.reduce((sum, part) => sum + part.tax, 0));
      // G17: tax on reverse-charge bills was the business's own; the supplier credits the price alone.
      const reverseChargeTax = q(parts.reduce((sum, part) => sum + (part.reverseCharge ? part.tax : 0), 0));
      const payableCredit = q(billedTaxable + billedTax - reverseChargeTax);
      const doc: Omit<PurchaseReturnRecord, "createdAt" | "updatedAt"> = {
        _id: returnId,
        number,
        supplierId: current.supplierId,
        supplierName: current.supplierName,
        locationId: current.locationId,
        goodsReceiptId: current._id,
        goodsReceiptNumber: current.number,
        returnedAt,
        reason: input.reason,
        currency: settings.currency,
        lines,
        totalValue: q(lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0)),
        unbilledValue: q(lines.reduce((sum, line) => sum + line.unbilledValue, 0)),
        billedTaxable,
        billedTax,
        ...(reverseChargeTax > 0 ? { reverseChargeTax } : {}),
        payableCredit,
        appliedToBills: applied.map((row) => ({ billId: row.billId, billNumber: billsById.get(row.billId)!.number, amount: row.amount, locationId: null })),
        unappliedCredit: unapplied,
        refunds: [],
        refundedAmount: 0,
        creditKeys: [],
        ...(input.note ? { note: input.note } : {}),
        createdBy: actorRef(actor),
        ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      };
      checkPurchaseReturn(doc);
      await insertReturn(tx, doc);

      // The bills: each credited line remembers it, each bill's due comes down by what it can take.
      const appliedByBill = new Map(applied.map((row) => [row.billId, row.amount]));
      for (const billId of creditByBill.keys()) {
        const bill = billsById.get(billId)!;
        const take = appliedByBill.get(billId) ?? 0;
        const creditedAmount = q((bill.creditedAmount ?? 0) + take);
        const state = billPaymentState({ total: bill.total, paidAmount: bill.paidAmount, creditedAmount }, settings.currency);
        await tx.update(supplierBills).set({ creditedAmount, dueAmount: state.dueAmount, status: state.status }).where(eq(supplierBills._id, bill._id));
        for (const part of parts.filter((entry) => entry.billId === billId)) {
          const billLine = bill.lines.find((entry) => String(entry._id) === part.billLineId)!;
          await tx
            .update(supplierBillLines)
            .set({
              creditedQuantity: roundQuantity((billLine.creditedQuantity ?? 0) + part.quantity),
              creditedTaxable: q((billLine.creditedTaxable ?? 0) + part.taxable),
              creditedTax: q((billLine.creditedTax ?? 0) + part.tax),
            })
            .where(eq(supplierBillLines._id, billLine._id));
        }
        if (take > 0) await insertBillCredit(tx, bill._id, { purchaseReturnId: returnId, purchaseReturnNumber: number, amount: take, at: returnedAt });
      }
      if (payableCredit > 0) await adjustSupplierPayable(current.supplierId, -payableCredit, { tx, currency: settings.currency });
      return { saved: (await readPurchaseReturn(returnId, tx))!, ledger };
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await returnByRequestKey(input.requestKey);
      if (winner) return viewReturn(winner, actor);
    }
    throw error;
  }

  await outcome.ledger.afterCommit();
  // accounting: purchase_return
  await postPurchaseReturnSafely(outcome.saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "purchase",
    resourceId: String(outcome.saved._id),
    resourceName: outcome.saved.number,
    changes: {
      summary: `Returned goods to ${outcome.saved.supplierName} on ${outcome.saved.number} (from ${outcome.saved.goodsReceiptNumber})`,
      after: {
        kind: "purchase_return",
        totalValue: outcome.saved.totalValue,
        unbilledValue: outcome.saved.unbilledValue,
        payableCredit: outcome.saved.payableCredit,
        unappliedCredit: outcome.saved.unappliedCredit,
      },
    },
  });
  return viewReturn(outcome.saved, actor);
}

// ---------------------------------------------------------------------------
// The credit no bill took: taken off another bill, or paid back
// ---------------------------------------------------------------------------

/** The caller's key on a later settlement, made theirs (as an advance's allocation key is). */
const settlementKeyOf = (actor: Pick<PurchasingViewer, "userId">, requestKey?: string) => requestKeyOf(actor.userId, requestKey);

/** `credit_keys` with the caller's key added, when there is one. */
const withKey = (key: string | undefined) => (key ? { creditKeys: sql`array_append(${purchaseReturns.creditKeys}, ${key}::text)` } : {});

/**
 * Takes what a return's credit left (`unappliedCredit`) off the supplier's
 * open bills — a bill recorded after the return, or one a reversed payment
 * left owing again — by hand or oldest due first. No money moves and the
 * supplier's payable stays as it is (the return already lowered it); the
 * bills' dues come down. A bill at another branch than the return's gets its
 * payable moved there in the books. The caller's key makes a retry change
 * nothing.
 */
export async function applyPurchaseReturnCredit(
  id: string,
  input: ApplyReturnCreditInput,
  actor: PurchasingActor,
  requestKey?: string,
): Promise<PurchaseReturnView> {
  if (!hasPermission(actor.permissions, SUPPLIER_REFUND_PERMISSION)) throw new AuthorizationError("You cannot settle supplier credits");
  const current = await loadPurchaseReturn(id, actor);
  const key = settlementKeyOf(actor, requestKey);
  if (key && (current.creditKeys ?? []).includes(key)) return viewReturn(current, actor);
  if (!((current.unappliedCredit ?? 0) > 0)) throw new ValidationError({ allocations: ["Nothing of this return's credit is left"] });
  const batch = key ? allocationBatchOf(key) : newId();
  const now = new Date();

  const saved = await withTransaction("purchasing.purchase_return.apply", async (tx) => {
    const ret = await readPurchaseReturn(current._id, tx);
    if (!ret) throw new NotFoundError("Purchase return");
    if (key && (ret.creditKeys ?? []).includes(key)) return ret;
    const q = (value: number) => quantizeToCurrency(value, ret.currency);
    // The supplier's open bills at the branches this viewer works at, as this transaction sees them.
    const bills = await readSupplierBills(
      tx,
      and(eq(supplierBills.supplierId, ret.supplierId), gt(supplierBills.dueAmount, 0), ne(supplierBills.status, "void"), branchCondition(actor, supplierBills.locationId)),
      { orderBy: [asc(supplierBills.dueDate), asc(supplierBills._id)] },
    );
    const open: OpenBill[] = bills.map((bill) => ({
      id: String(bill._id),
      supplierId: String(ret.supplierId),
      dueAmount: bill.dueAmount,
      dueDate: bill.dueDate,
      billDate: bill.billDate,
      number: bill.number,
    }));
    let plan: AllocationPlan;
    try {
      plan = input.autoAllocate
        ? autoAllocate({ available: ret.unappliedCredit, bills: open, currency: ret.currency })
        : planAllocations({
            available: ret.unappliedCredit,
            supplierId: String(ret.supplierId),
            bills: open,
            allocations: input.allocations.map((row) => ({ billId: idOf(row.billId), amount: row.amount })),
            currency: ret.currency,
          });
    } catch (error) {
      throw asValidationError(error);
    }
    if (plan.allocations.length === 0) throw new ValidationError({ allocations: ["Choose at least one bill to take the credit off"] });

    const [updated] = await tx
      .update(purchaseReturns)
      .set({ unappliedCredit: q(ret.unappliedCredit - plan.allocated), ...withKey(key) })
      .where(and(eq(purchaseReturns._id, ret._id), eq(purchaseReturns.unappliedCredit, ret.unappliedCredit)))
      .returning({ _id: purchaseReturns._id });
    if (!updated) throw new ConflictError("This return's credit was settled by someone else meanwhile. Reload it and try again.");

    const byId = new Map(bills.map((bill) => [String(bill._id), bill]));
    const rows: PurchaseReturnApplicationRecord[] = [];
    for (const allocation of plan.allocations) {
      const bill = byId.get(String(allocation.billId))!;
      const creditedAmount = q((bill.creditedAmount ?? 0) + allocation.amount);
      const state = billPaymentState({ total: bill.total, paidAmount: bill.paidAmount, creditedAmount }, ret.currency);
      const [billUpdated] = await tx
        .update(supplierBills)
        .set({ creditedAmount, dueAmount: state.dueAmount, status: state.status })
        .where(
          and(
            eq(supplierBills._id, bill._id),
            ne(supplierBills.status, "void"),
            eq(supplierBills.paidAmount, bill.paidAmount ?? 0),
            eq(supplierBills.creditedAmount, bill.creditedAmount ?? 0),
          ),
        )
        .returning({ _id: supplierBills._id });
      if (!billUpdated) throw new ConflictError(`${bill.number} was paid, credited or voided meanwhile. Reload and try again.`);
      await insertBillCredit(tx, bill._id, { purchaseReturnId: ret._id, purchaseReturnNumber: ret.number, amount: allocation.amount, at: now });
      rows.push({ billId: bill._id, billNumber: bill.number, amount: allocation.amount, at: now, batch, locationId: bill.locationId, by: actorRef(actor) });
    }
    await insertApplications(tx, ret._id, ret.appliedToBills.length, rows);
    return (await readPurchaseReturn(ret._id, tx))!;
  });

  // accounting: purchase_return (a bill at another branch: Dr AP there / Cr AP at the return's branch, keyed by the batch)
  await postPurchaseReturnSafely(saved._id);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "purchase",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `Took the credit of ${saved.number} off bills`,
      after: { applied: (saved.appliedToBills ?? []).filter((row) => row.batch === batch).map((row) => `${row.billNumber}: ${row.amount}`), unapplied: saved.unappliedCredit },
    },
  });
  return viewReturn(saved, actor);
}

/**
 * Money the supplier paid back for what a return's credit left: into a cash
 * or bank account at the return's branch. The credit left comes down, the
 * supplier's payable goes back up by the amount (they no longer hold it), and
 * the books get Dr that account / Cr accounts payable. The caller's key makes
 * a retry change nothing.
 */
export async function recordPurchaseReturnRefund(
  id: string,
  input: RecordSupplierRefundInput,
  actor: PurchasingActor,
  requestKey?: string,
): Promise<PurchaseReturnView> {
  if (!hasPermission(actor.permissions, SUPPLIER_REFUND_PERMISSION)) throw new AuthorizationError("You cannot record supplier refunds");
  const current = await loadPurchaseReturn(id, actor);
  try {
    assertLocationAccess(actor.scope, String(current.locationId));
  } catch {
    throw new AuthorizationError("You can only record money coming into a branch you work at");
  }
  const key = settlementKeyOf(actor, requestKey);
  if (key && (current.creditKeys ?? []).includes(key)) return viewReturn(current, actor);
  const refund = await buildSupplierRefund(input, {
    available: current.unappliedCredit ?? 0,
    notBefore: current.returnedAt,
    locationId: String(current.locationId),
    currency: current.currency,
    actor,
    key,
  });

  const saved = await withTransaction("purchasing.purchase_return.refund", async (tx) => {
    const ret = await readPurchaseReturn(current._id, tx);
    if (!ret) throw new NotFoundError("Purchase return");
    if (key && (ret.creditKeys ?? []).includes(key)) return ret;
    const q = (value: number) => quantizeToCurrency(value, ret.currency);
    if (refund.amount > q(ret.unappliedCredit ?? 0)) {
      throw new ValidationError({ amount: [`At most ${q(ret.unappliedCredit ?? 0)} is left to pay back`] });
    }
    const [updated] = await tx
      .update(purchaseReturns)
      .set({ unappliedCredit: q(ret.unappliedCredit - refund.amount), refundedAmount: q((ret.refundedAmount ?? 0) + refund.amount), ...withKey(key) })
      .where(and(eq(purchaseReturns._id, ret._id), eq(purchaseReturns.unappliedCredit, ret.unappliedCredit)))
      .returning({ _id: purchaseReturns._id });
    if (!updated) throw new ConflictError("This return's credit was settled by someone else meanwhile. Reload it and try again.");
    await tx.insert(purchaseReturnRefunds).values({ ...refundColumns(refund), purchaseReturnId: ret._id, position: ret.refunds.length });
    await adjustSupplierPayable(ret.supplierId, refund.amount, { tx, currency: ret.currency });
    return (await readPurchaseReturn(ret._id, tx))!;
  });

  // accounting: purchase_return (refund: Dr the account / Cr AP, keyed by the refund)
  await postPurchaseReturnSafely(saved._id);
  await audit(actor.audit, {
    action: "REFUND",
    resource: "purchase",
    resourceId: String(saved._id),
    resourceName: saved.number,
    changes: {
      summary: `${saved.supplierName} paid back ${refund.amount} ${saved.currency} of the credit of ${saved.number}`,
      after: { refunded: saved.refundedAmount, unapplied: saved.unappliedCredit },
    },
  });
  return viewReturn(saved, actor);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getPurchaseReturn(id: string, viewer: PurchasingViewer): Promise<PurchaseReturnView> {
  return viewReturn(await loadPurchaseReturn(id, viewer), viewer);
}

async function purchaseReturnListFilter(query: PurchaseReturnListQuery, viewer: PurchasingViewer): Promise<SQL | undefined> {
  const conditions: Array<SQL | undefined> = [
    branchCondition(viewer, purchaseReturns.locationId, query.location),
    withinWindow(purchaseReturns.returnedAt, await inventoryDateWindow(query.date)),
  ];
  if (query.supplierId) conditions.push(eq(purchaseReturns.supplierId, idOf(query.supplierId)));
  if (query.goodsReceiptId) conditions.push(eq(purchaseReturns.goodsReceiptId, idOf(query.goodsReceiptId)));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(or(ilike(purchaseReturns.number, pattern), ilike(purchaseReturns.supplierName, pattern), ilike(purchaseReturns.goodsReceiptNumber, pattern)));
  }
  return and(...conditions);
}

export async function listPurchaseReturns(query: PurchaseReturnListQuery, viewer: PurchasingViewer): Promise<ListResult<PurchaseReturnListRow>> {
  const where = await purchaseReturnListFilter(query, viewer);
  const [docs, [{ total }]] = await Promise.all([
    db
      .select({
        _id: purchaseReturns._id,
        number: purchaseReturns.number,
        supplierId: purchaseReturns.supplierId,
        supplierName: purchaseReturns.supplierName,
        locationId: purchaseReturns.locationId,
        goodsReceiptId: purchaseReturns.goodsReceiptId,
        goodsReceiptNumber: purchaseReturns.goodsReceiptNumber,
        returnedAt: purchaseReturns.returnedAt,
        reason: purchaseReturns.reason,
        totalValue: purchaseReturns.totalValue,
        payableCredit: purchaseReturns.payableCredit,
        currency: purchaseReturns.currency,
        units: sql<string>`(select coalesce(sum(${purchaseReturnLines.quantity}), 0) from ${purchaseReturnLines} where ${purchaseReturnLines.purchaseReturnId} = ${purchaseReturns._id})`.mapWith(
          parseNumeric,
        ),
      })
      .from(purchaseReturns)
      .where(where)
      .orderBy(
        ...listOrder(
          query,
          { number: naturalSortKey(purchaseReturns.number), supplier: naturalSortKey(purchaseReturns.supplierName), value: purchaseReturns.totalValue, returnedAt: purchaseReturns.returnedAt },
          [desc(purchaseReturns.returnedAt), desc(purchaseReturns._id)],
        ),
      )
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(purchaseReturns).where(where) as Promise<Array<{ total: number }>>,
  ]);
  const names = await locationNames(docs.map((doc) => doc.locationId));
  const rows = docs.map(
    (doc): PurchaseReturnListRow => ({
      id: doc._id,
      number: doc.number,
      supplier: { id: doc.supplierId, name: doc.supplierName },
      location: { id: doc.locationId, name: names.get(doc.locationId) ?? "" },
      goodsReceipt: { id: doc.goodsReceiptId, number: doc.goodsReceiptNumber },
      returnedAt: doc.returnedAt.toISOString(),
      reason: doc.reason,
      units: roundQuantity(doc.units),
      totalValue: doc.totalValue,
      payableCredit: doc.payableCredit,
      currency: doc.currency,
    }),
  );
  return listResult(rows, query.page, query.limit, total);
}
