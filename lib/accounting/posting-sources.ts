import "server-only";

import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import {
  customerAdvanceRefunds,
  customerReceiptAllocations,
  customerReceipts,
  customerWriteOffLines,
  customerWriteOffs,
  giftCards,
  giftCardTransactions,
  goodsReceiptLines,
  goodsReceipts,
  loyaltyTransactions,
  purchaseReturnApplications,
  purchaseReturnLines,
  purchaseReturnRefunds,
  purchaseReturns,
  registerCashEvents,
  registerSessionClosings,
  registerSessions,
  saleLines,
  saleReturnBalanceRefunds,
  saleReturnExchangeSettlements,
  saleReturnLines,
  saleReturns,
  sales,
  saleTenders,
  stockAdjustmentLines,
  stockAdjustments,
  stockCounts,
  stockMovements,
  storeCreditTransactions,
  supplierBillLines,
  supplierBills,
  supplierPaymentAllocations,
  supplierPaymentRefunds,
  supplierPayments,
  transferItems,
  transfers,
} from "@/lib/pg/schema";
import { idOrNull, type Executor } from "@/lib/accounting/books-db";
import type {
  CashEventLike,
  CustomerAdvanceRefundLike,
  CustomerReceiptLike,
  CustomerWriteOffLike,
  ExchangeSettlementLike,
  GiftCardTransactionLike,
  GoodsReceiptLike,
  LoyaltyTransactionLike,
  PurchaseReturnLike,
  RegisterSessionLike,
  SaleLike,
  SaleReturnLike,
  StockAdjustmentLike,
  StoreCreditTransactionLike,
  SupplierBillLike,
  SupplierPaymentLike,
  SupplierRefundLike,
  TransferLike,
} from "@/lib/accounting/postings";

/**
 * The operational documents as the posting planners read them
 * (lib/accounting/post-events.ts, the reconcile and the books check), from
 * their PostgreSQL tables: each read once by id, child rows in the order
 * they were written, in the field names the MongoDB documents had, so the
 * pure rules (lib/accounting/postings.ts) read them unchanged. Only what a
 * rule or a planner reads is read.
 *
 * The documents are their modules' (sales, purchasing, stock, receivables,
 * gift cards, loyalty); nothing here writes them. A module that ships its
 * own record reader (T4.6's lib/purchasing/purchase-records.ts) can take a
 * reader's place: the fields match.
 */

const db = (): Executor => getDb();

/** Rows of a child table by parent, in `position` order. */
function byParent<R extends Record<string, unknown>>(rows: readonly R[], key: keyof R): Map<string, R[]> {
  const map = new Map<string, R[]>();
  for (const row of rows) {
    const parent = String(row[key]);
    const list = map.get(parent);
    if (list) list.push(row);
    else map.set(parent, [row]);
  }
  return map;
}

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

// ---------------------------------------------------------------------------
// Sales and returns
// ---------------------------------------------------------------------------

export interface SaleSource extends SaleLike {
  _id: string;
  status: string;
  voidedAt: Date | null;
  voidReason: string | null;
  stockKey: string | null;
}

export async function readSale(id: string, executor: Executor = db()): Promise<SaleSource | null> {
  const saleId = idOrNull(id);
  if (!saleId) return null;
  const [row] = await executor.select().from(sales).where(eq(sales._id, saleId)).limit(1);
  if (!row) return null;
  const [lines, tenders] = [
    await executor.select().from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(asc(saleLines.position)),
    await executor.select().from(saleTenders).where(eq(saleTenders.saleId, saleId)).orderBy(asc(saleTenders.position)),
  ];
  return {
    _id: row._id,
    number: row.number,
    channel: row.channel,
    locationId: row.locationId,
    customerId: row.customerId ?? null,
    tenders: tenders.map((tender) => ({
      method: tender.method,
      amount: num(tender.amount),
      kind: tender.kind,
      collectedAt: tender.collectedAt,
      requestId: tender.requestId ?? null,
      meta: tender.meta ?? null,
    })),
    lines: lines.map((line) => ({
      _id: line._id,
      kind: line.kind,
      qty: num(line.qty),
      unitPrice: num(line.unitPrice),
      amount: num(line.amount),
      saleDiscount: num(line.saleDiscount),
      tax: line.taxable !== null && line.tax !== null ? { taxable: num(line.taxable), tax: num(line.tax) } : null,
      unitCost: numOrNull(line.unitCost),
    })),
    subtotal: num(row.subtotal),
    discount: num(row.discount),
    tax: num(row.tax),
    total: num(row.total),
    rounding: row.rounding ? { adjustment: num(row.rounding.adjustment) } : null,
    soldAt: row.soldAt,
    dueKind: row.dueKind ?? null,
    status: row.status,
    voidedAt: row.voidedAt ?? null,
    voidReason: row.voidReason ?? null,
    stockKey: row.stockKey ?? null,
  };
}

export interface SaleReturnSource extends SaleReturnLike {
  _id: string;
  saleId: string;
  customerId: string | null;
  lines: Array<SaleReturnLike["lines"][number] & { _id: string; saleLineId: string }>;
  exchangeSettlements: Array<ExchangeSettlementLike & { _id: string }>;
  stockKey: string | null;
}

export async function readSaleReturn(id: string, executor: Executor = db()): Promise<SaleReturnSource | null> {
  const returnId = idOrNull(id);
  if (!returnId) return null;
  const [row] = await executor.select().from(saleReturns).where(eq(saleReturns._id, returnId)).limit(1);
  if (!row) return null;
  const lines = await executor.select().from(saleReturnLines).where(eq(saleReturnLines.returnId, returnId)).orderBy(asc(saleReturnLines.position));
  const balances = await executor
    .select()
    .from(saleReturnBalanceRefunds)
    .where(eq(saleReturnBalanceRefunds.returnId, returnId))
    .orderBy(asc(saleReturnBalanceRefunds.position));
  const settlements = await executor
    .select()
    .from(saleReturnExchangeSettlements)
    .where(eq(saleReturnExchangeSettlements.returnId, returnId))
    .orderBy(asc(saleReturnExchangeSettlements.position));
  return {
    _id: row._id,
    number: row.number,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    locationId: row.locationId,
    customerId: row.customerId ?? null,
    lines: lines.map((line) => ({
      _id: line._id,
      saleLineId: line.saleLineId,
      kind: line.kind,
      qty: num(line.qty),
      amount: num(line.amount),
      tax: num(line.tax),
      restocked: line.restocked,
      unitCost: numOrNull(line.unitCost),
    })),
    total: num(row.total),
    refund: {
      method: row.refundMethod,
      amount: num(row.refundAmount),
      balances: balances.map((entry) => ({ method: entry.method, amount: num(entry.amount) })),
    },
    returnedAt: row.returnedAt,
    exchangeSettlements: settlements.map((entry) => ({ _id: entry._id, kind: entry.kind, amount: num(entry.amount), at: entry.at })),
    stockKey: row.stockKey ?? null,
  };
}

/** A return's sale lines (`saleLineId` → the line), for a return's true-up (lib/accounting/stock-trueup.ts). */
export async function saleReturnLineSaleLines(returnId: string, executor: Executor = db()): Promise<{ saleId: string; lines: Array<{ _id: string; saleLineId: string }> } | null> {
  const id = idOrNull(returnId);
  if (!id) return null;
  const [row] = await executor.select({ saleId: saleReturns.saleId }).from(saleReturns).where(eq(saleReturns._id, id)).limit(1);
  if (!row) return null;
  const lines = await executor
    .select({ _id: saleReturnLines._id, saleLineId: saleReturnLines.saleLineId })
    .from(saleReturnLines)
    .where(eq(saleReturnLines.returnId, id));
  return { saleId: row.saleId, lines };
}

/** A sale's stock key (`<stockKey>:<line id>` names its movements), or null. */
export async function saleStockKey(saleId: unknown, executor: Executor = db()): Promise<string | null> {
  const id = idOrNull(saleId);
  if (!id) return null;
  const [row] = await executor.select({ stockKey: sales.stockKey }).from(sales).where(eq(sales._id, id)).limit(1);
  return row?.stockKey ?? null;
}

// ---------------------------------------------------------------------------
// Registers
// ---------------------------------------------------------------------------

export interface RegisterSessionSource extends RegisterSessionLike {
  _id: string;
  cashEvents: CashEventLike[];
}

export async function readRegisterSession(id: string, executor: Executor = db()): Promise<RegisterSessionSource | null> {
  const sessionId = idOrNull(id);
  if (!sessionId) return null;
  const [row] = await executor.select().from(registerSessions).where(eq(registerSessions._id, sessionId)).limit(1);
  if (!row) return null;
  const [closing] = await executor.select().from(registerSessionClosings).where(eq(registerSessionClosings.registerSessionId, sessionId)).limit(1);
  const events = await executor
    .select()
    .from(registerCashEvents)
    .where(eq(registerCashEvents.registerSessionId, sessionId))
    .orderBy(asc(registerCashEvents.position));
  return {
    _id: row._id,
    number: row.number,
    locationId: row.locationId,
    status: row.status,
    closedAt: row.closedAt ?? null,
    closing: closing ? { variance: closing.variance } : null,
    cashEvents: events.map((event) => ({ kind: event.kind, amount: num(event.amount), reason: event.reason ?? null, at: event.at, requestId: event.requestId })),
  };
}

// ---------------------------------------------------------------------------
// Loyalty, gift cards, store credit
// ---------------------------------------------------------------------------

function loyaltyOf(row: typeof loyaltyTransactions.$inferSelect): LoyaltyTransactionLike & { _id: string } {
  return {
    _id: row._id,
    kind: row.kind,
    reverses: row.reverses ?? null,
    value: num(row.value),
    points: num(row.points),
    locationId: row.locationId ?? null,
    customerId: row.customerId,
    at: row.at,
    saleNumber: row.saleNumber ?? null,
    returnNumber: row.returnNumber ?? null,
    reason: row.reason ?? null,
  };
}

/** Loyalty rows matching `where`, oldest first. */
export async function loyaltyRowsWhere(where: SQL, executor: Executor = db()): Promise<Array<LoyaltyTransactionLike & { _id: string }>> {
  const rows = await executor.select().from(loyaltyTransactions).where(where).orderBy(asc(loyaltyTransactions.at), asc(loyaltyTransactions._id));
  return rows.map(loyaltyOf);
}

export async function readLoyaltyTransaction(id: string, executor: Executor = db()): Promise<(LoyaltyTransactionLike & { _id: string }) | null> {
  const rowId = idOrNull(id);
  if (!rowId) return null;
  const [row] = await executor.select().from(loyaltyTransactions).where(eq(loyaltyTransactions._id, rowId)).limit(1);
  return row ? loyaltyOf(row) : null;
}

export async function readGiftCardTransaction(
  id: string,
  executor: Executor = db(),
): Promise<{ txn: GiftCardTransactionLike & { _id: string }; card: { customerId: string | null; issuePurpose: string | null } | null } | null> {
  const txnId = idOrNull(id);
  if (!txnId) return null;
  const [row] = await executor.select().from(giftCardTransactions).where(eq(giftCardTransactions._id, txnId)).limit(1);
  if (!row) return null;
  const [card] = await executor
    .select({ customerId: giftCards.customerId, issuePurpose: giftCards.issuePurpose })
    .from(giftCards)
    .where(eq(giftCards._id, row.giftCardId))
    .limit(1);
  return {
    txn: {
      _id: row._id,
      kind: row.kind,
      source: row.source ?? null,
      saleId: row.saleId ?? null,
      returnId: row.returnId ?? null,
      amount: num(row.amount),
      at: row.at,
      locationId: row.locationId ?? null,
      giftCardId: row.giftCardId,
      cardNumber: row.cardNumber,
      // R12: set by the void (a customer, or null for income); a row written before carries none.
      ...(row.storeCreditSet ? { storeCreditCustomerId: row.storeCreditCustomerId ?? null } : {}),
    },
    card: card ? { customerId: card.customerId ?? null, issuePurpose: card.issuePurpose ?? null } : null,
  };
}

/** R6: the issue rows of one import batch (`import:<batchId>:<row>`). */
export async function giftCardImportRows(batchId: string, executor: Executor = db()): Promise<Array<Pick<GiftCardTransactionLike, "amount" | "at" | "kind">>> {
  const rows = await executor
    .select({ amount: giftCardTransactions.amount, at: giftCardTransactions.at, kind: giftCardTransactions.kind })
    .from(giftCardTransactions)
    .where(and(sql`${giftCardTransactions.key} like ${`import:${escapeLike(batchId)}:%`}`, eq(giftCardTransactions.kind, "issue")));
  return rows.map((row) => ({ amount: num(row.amount), at: row.at, kind: row.kind }));
}

export async function readStoreCreditTransaction(id: string, executor: Executor = db()): Promise<(StoreCreditTransactionLike & { _id: string }) | null> {
  const txnId = idOrNull(id);
  if (!txnId) return null;
  const [row] = await executor.select().from(storeCreditTransactions).where(eq(storeCreditTransactions._id, txnId)).limit(1);
  if (!row) return null;
  return {
    _id: row._id,
    type: row.type,
    source: row.source,
    amount: num(row.amount),
    locationId: row.locationId ?? null,
    customerId: row.customerId,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Purchasing
// ---------------------------------------------------------------------------

export interface GoodsReceiptSource extends GoodsReceiptLike {
  _id: string;
}

export async function readGoodsReceipt(id: string, executor: Executor = db()): Promise<GoodsReceiptSource | null> {
  const grnId = idOrNull(id);
  if (!grnId) return null;
  const [row] = await executor.select().from(goodsReceipts).where(eq(goodsReceipts._id, grnId)).limit(1);
  if (!row) return null;
  const lines = await executor.select().from(goodsReceiptLines).where(eq(goodsReceiptLines.goodsReceiptId, grnId)).orderBy(asc(goodsReceiptLines.position));
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    locationId: row.locationId,
    receivedAt: row.receivedAt,
    lines: lines.map((line) => ({ quantity: num(line.quantity), unitCost: num(line.unitCost), reversedUnitCost: numOrNull(line.reversedUnitCost) })),
    status: row.status,
    reversedStockValue: numOrNull(row.reversedStockValue),
    reversedAt: row.reversedAt ?? null,
    reversalReason: row.reversalReason ?? null,
    updatedAt: row.updatedAt,
  };
}

export interface SupplierBillSource extends SupplierBillLike {
  _id: string;
  status: string;
  voidedAt: Date | null;
  voidReason: string | null;
  updatedAt: Date;
}

export async function readSupplierBill(id: string, executor: Executor = db()): Promise<SupplierBillSource | null> {
  const billId = idOrNull(id);
  if (!billId) return null;
  const [row] = await executor.select().from(supplierBills).where(eq(supplierBills._id, billId)).limit(1);
  if (!row) return null;
  const lines = await executor.select().from(supplierBillLines).where(eq(supplierBillLines.supplierBillId, billId)).orderBy(asc(supplierBillLines.position));
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    supplierReference: row.supplierReference ?? null,
    locationId: row.locationId,
    billDate: row.billDate,
    total: num(row.total),
    // G17: the business accounts for the tax (its output side too).
    reverseCharge: row.reverseCharge === true,
    lines: lines.map((line) => ({ kind: line.kind, variance: numOrNull(line.variance), taxable: num(line.taxable), taxAmount: num(line.taxAmount) })),
    status: row.status,
    voidedAt: row.voidedAt ?? null,
    voidReason: row.voidReason ?? null,
    updatedAt: row.updatedAt,
  };
}

function refundOf(row: typeof supplierPaymentRefunds.$inferSelect | typeof purchaseReturnRefunds.$inferSelect): SupplierRefundLike & { _id: string } {
  return {
    _id: row._id,
    amount: num(row.amount),
    at: row.at,
    accountId: row.accountId,
    method: row.method ?? null,
    accountLocationId: row.accountLocationId ?? null,
  };
}

export interface PurchaseReturnSource extends PurchaseReturnLike {
  _id: string;
  refunds: Array<SupplierRefundLike & { _id: string }>;
}

export async function readPurchaseReturn(id: string, executor: Executor = db()): Promise<PurchaseReturnSource | null> {
  const returnId = idOrNull(id);
  if (!returnId) return null;
  const [row] = await executor.select().from(purchaseReturns).where(eq(purchaseReturns._id, returnId)).limit(1);
  if (!row) return null;
  const lines = await executor
    .select()
    .from(purchaseReturnLines)
    .where(eq(purchaseReturnLines.purchaseReturnId, returnId))
    .orderBy(asc(purchaseReturnLines.position));
  const applied = await executor
    .select()
    .from(purchaseReturnApplications)
    .where(eq(purchaseReturnApplications.purchaseReturnId, returnId))
    .orderBy(asc(purchaseReturnApplications.position));
  const refunds = await executor
    .select()
    .from(purchaseReturnRefunds)
    .where(eq(purchaseReturnRefunds.purchaseReturnId, returnId))
    .orderBy(asc(purchaseReturnRefunds.position));
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    locationId: row.locationId,
    returnedAt: row.returnedAt,
    updatedAt: row.updatedAt,
    unbilledValue: num(row.unbilledValue),
    billedTaxable: num(row.billedTaxable),
    billedTax: num(row.billedTax),
    // G17: what reverse-charge bills carried of that tax.
    reverseChargeTax: num(row.reverseChargeTax),
    lines: lines.map((line) => ({ quantity: num(line.quantity), unitCost: num(line.unitCost), stockUnitCost: numOrNull(line.stockUnitCost) })),
    appliedToBills: applied.map((entry) => ({
      batch: entry.batch ?? null,
      locationId: entry.locationId ?? null,
      amount: num(entry.amount),
      at: entry.at ?? null,
      billNumber: entry.billNumber,
    })),
    refunds: refunds.map(refundOf),
  };
}

export interface SupplierPaymentSource extends SupplierPaymentLike {
  _id: string;
  status: string;
  reversedAt: Date | null;
  reversalReason: string | null;
  updatedAt: Date;
  refunds: Array<SupplierRefundLike & { _id: string }>;
}

export async function readSupplierPayment(id: string, executor: Executor = db()): Promise<SupplierPaymentSource | null> {
  const paymentId = idOrNull(id);
  if (!paymentId) return null;
  const [row] = await executor.select().from(supplierPayments).where(eq(supplierPayments._id, paymentId)).limit(1);
  if (!row) return null;
  const allocations = await executor
    .select()
    .from(supplierPaymentAllocations)
    .where(eq(supplierPaymentAllocations.supplierPaymentId, paymentId))
    .orderBy(asc(supplierPaymentAllocations.position));
  const refunds = await executor
    .select()
    .from(supplierPaymentRefunds)
    .where(eq(supplierPaymentRefunds.supplierPaymentId, paymentId))
    .orderBy(asc(supplierPaymentRefunds.position));
  return {
    _id: row._id,
    number: row.number,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    locationId: row.locationId,
    paidAt: row.paidAt,
    method: row.method ?? null,
    accountId: row.accountId ?? null,
    accountLocationId: row.accountLocationId ?? null,
    amount: num(row.amount),
    // G16: held back for the tax office; the account paid the rest.
    withheldAmount: num(row.withheldAmount),
    allocations: allocations.map((entry) => ({
      amount: num(entry.amount),
      at: entry.at,
      batch: entry.batch ?? null,
      locationId: entry.locationId ?? null,
      billNumber: entry.billNumber,
    })),
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversalReason: row.reversalReason ?? null,
    updatedAt: row.updatedAt,
    refunds: refunds.map(refundOf),
  };
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

export type StockAdjustmentSource = StockAdjustmentLike & { _id: string };

/** Applied (or any) stock adjustments matching `where`, with their lines. */
export async function stockAdjustmentsWhere(where: SQL, executor: Executor = db()): Promise<StockAdjustmentSource[]> {
  const rows = await executor.select().from(stockAdjustments).where(where).orderBy(asc(stockAdjustments._id));
  if (rows.length === 0) return [];
  const lines = await executor
    .select({ parent: stockAdjustmentLines.stockAdjustmentId, qtyChange: stockAdjustmentLines.qtyChange, unitCost: stockAdjustmentLines.unitCost, position: stockAdjustmentLines.position })
    .from(stockAdjustmentLines)
    .where(inArray(stockAdjustmentLines.stockAdjustmentId, rows.map((row) => row._id)))
    .orderBy(asc(stockAdjustmentLines.stockAdjustmentId), asc(stockAdjustmentLines.position));
  const linesOf = byParent(lines, "parent");
  return rows.map((row) => ({
    _id: row._id,
    number: row.number,
    status: row.status,
    locationId: row.locationId,
    reason: row.reason,
    movementKind: row.movementKind,
    source: row.sourceKind ? { kind: row.sourceKind, id: row.sourceId ?? null, number: row.sourceNumber ?? null } : null,
    lines: (linesOf.get(row._id) ?? []).map((line) => ({ qtyChange: num(line.qtyChange), unitCost: numOrNull(line.unitCost) })),
    appliedAt: row.appliedAt ?? null,
    decidedAt: row.decidedAt ?? null,
    createdAt: row.createdAt,
  }));
}

export async function readStockAdjustment(id: string, executor: Executor = db()): Promise<StockAdjustmentSource | null> {
  const adjustmentId = idOrNull(id);
  if (!adjustmentId) return null;
  return (await stockAdjustmentsWhere(eq(stockAdjustments._id, adjustmentId), executor))[0] ?? null;
}

/** The adjustment a count's approval applied, or null. */
export async function stockCountAdjustmentId(countId: string, executor: Executor = db()): Promise<string | null> {
  const id = idOrNull(countId);
  if (!id) return null;
  const [row] = await executor.select({ adjustmentId: stockCounts.adjustmentId }).from(stockCounts).where(eq(stockCounts._id, id)).limit(1);
  return row?.adjustmentId ?? null;
}

export interface TransferSource extends TransferLike {
  _id: string;
  status: string;
  cancelledAt: Date | null;
}

export async function readTransfer(id: string, executor: Executor = db()): Promise<TransferSource | null> {
  const transferId = idOrNull(id);
  if (!transferId) return null;
  const [row] = await executor.select().from(transfers).where(eq(transfers._id, transferId)).limit(1);
  if (!row) return null;
  const items = await executor.select().from(transferItems).where(eq(transferItems.transferId, transferId)).orderBy(asc(transferItems.position));
  return {
    _id: row._id,
    number: row.number,
    fromLocationId: row.fromLocationId,
    toLocationId: row.toLocationId,
    items: items.map((item) => ({ quantity: num(item.quantity), unitCost: numOrNull(item.unitCost) })),
    shippedAt: row.shippedAt ?? null,
    status: row.status,
    cancelledAt: row.cancelledAt ?? null,
  };
}

/** A stock movement as the opening-stock rule and the true-up read it. */
export interface MovementSource {
  _id: string;
  key: string;
  kind: string;
  at: Date;
  productId: string;
  variantId: string | null;
  locationId: string;
  qty: number;
  unitCost: number | null;
  qtyAfter: number;
  avgCostAfter: number | null;
  source: { kind: string | null; id: string | null; number: string | null } | null;
}

export async function movementsWhere(where: SQL, executor: Executor = db()): Promise<MovementSource[]> {
  const rows = await executor.select().from(stockMovements).where(where).orderBy(asc(stockMovements._id));
  return rows.map((row) => ({
    _id: row._id,
    key: row.key,
    kind: row.kind,
    at: row.at,
    productId: row.productId,
    variantId: row.variantId ?? null,
    locationId: row.locationId,
    qty: num(row.qty),
    unitCost: numOrNull(row.unitCost),
    qtyAfter: num(row.qtyAfter),
    avgCostAfter: numOrNull(row.avgCostAfter),
    source: row.sourceKind || row.sourceId || row.sourceNumber ? { kind: row.sourceKind ?? null, id: row.sourceId ?? null, number: row.sourceNumber ?? null } : null,
  }));
}

/** Movements whose key starts with `prefix` (of one kind when given). */
export function keyStartsWith(prefix: string): SQL {
  return sql`${stockMovements.key} like ${`${escapeLike(prefix)}%`}`;
}

// ---------------------------------------------------------------------------
// Receivables
// ---------------------------------------------------------------------------

export interface CustomerReceiptSource extends CustomerReceiptLike {
  _id: string;
  status: string;
  reversedAt: Date | null;
  reversalReason: string | null;
  updatedAt: Date;
  refunds: Array<CustomerAdvanceRefundLike & { _id: string; reversedAt: Date | null; reversalReason: string | null }>;
}

export async function readCustomerReceipt(id: string, executor: Executor = db()): Promise<CustomerReceiptSource | null> {
  const receiptId = idOrNull(id);
  if (!receiptId) return null;
  const [row] = await executor.select().from(customerReceipts).where(eq(customerReceipts._id, receiptId)).limit(1);
  if (!row) return null;
  const allocations = await executor
    .select()
    .from(customerReceiptAllocations)
    .where(eq(customerReceiptAllocations.receiptId, receiptId))
    .orderBy(asc(customerReceiptAllocations.position));
  const refunds = await executor
    .select()
    .from(customerAdvanceRefunds)
    .where(eq(customerAdvanceRefunds.receiptId, receiptId))
    .orderBy(asc(customerAdvanceRefunds.position));
  return {
    _id: row._id,
    number: row.number,
    customerId: row.customerId,
    customerName: row.customerName,
    locationId: row.locationId,
    receivedAt: row.receivedAt,
    method: row.method,
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    amount: num(row.amount),
    allocations: allocations.map((entry) => ({
      amount: num(entry.amount),
      at: entry.at,
      batch: entry.batch,
      locationId: entry.locationId,
      saleNumber: entry.saleNumber,
    })),
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversalReason: row.reversalReason ?? null,
    updatedAt: row.updatedAt,
    refunds: refunds.map((refund) => ({
      _id: refund._id,
      amount: num(refund.amount),
      at: refund.at,
      method: refund.method,
      accountId: refund.accountId,
      accountLocationId: refund.accountLocationId ?? null,
      reversedAt: refund.reversedAt ?? null,
      reversalReason: refund.reversalReason ?? null,
    })),
  };
}

export interface CustomerWriteOffSource extends CustomerWriteOffLike {
  _id: string;
  status: string;
  reversedAt: Date | null;
  reversalReason: string | null;
  updatedAt: Date;
}

export async function readCustomerWriteOff(id: string, executor: Executor = db()): Promise<CustomerWriteOffSource | null> {
  const writeOffId = idOrNull(id);
  if (!writeOffId) return null;
  const [row] = await executor.select().from(customerWriteOffs).where(eq(customerWriteOffs._id, writeOffId)).limit(1);
  if (!row) return null;
  const lines = await executor
    .select()
    .from(customerWriteOffLines)
    .where(eq(customerWriteOffLines.writeOffId, writeOffId))
    .orderBy(asc(customerWriteOffLines.position));
  return {
    _id: row._id,
    customerId: row.customerId,
    customerName: row.customerName,
    kind: row.kind,
    writtenOffAt: row.writtenOffAt,
    lines: lines.map((line) => ({ amount: num(line.amount), number: line.number, locationId: line.locationId })),
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversalReason: row.reversalReason ?? null,
    updatedAt: row.updatedAt,
  };
}
