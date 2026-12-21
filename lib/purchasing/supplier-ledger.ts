import "server-only";

import { and, count, desc, eq, gt, inArray, lt, ne, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { goodsReceipts, openingDues, purchaseOrders, purchaseReturns, supplierBills, supplierPayments } from "@/lib/pg/schema";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { branchCondition, OBJECT_ID, purchasingSettings } from "@/lib/purchasing/purchasing-context";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";
import { supplierPayableWithin } from "@/lib/suppliers/supplier-branch-payable";
import { supplierStatement } from "@/lib/payables/statements";

/**
 * A supplier's balance from the purchasing documents themselves:
 *
 *   payable = Σ bills' totals (not void) − Σ payments − Σ purchase returns' payable credit
 *             + Σ what the supplier paid back (returns' credit, payments' advance)
 *
 * `Supplier.balances.payable` is a cache of exactly this, moved in the same
 * transaction as each document; `supplierPayableFromDocuments` is the truth
 * G2's reconcile writes back with `setSupplierPayableCache`. Below zero, the
 * supplier holds the business's money (advances, credit from returns). A
 * reversed payment (G2) paid nothing.
 *
 * The statement is G2's (lib/payables/statements.ts), read here in the
 * Purchases tab's shape.
 */

type DocumentTable = typeof supplierBills | typeof supplierPayments | typeof purchaseReturns | typeof openingDues | typeof purchaseOrders | typeof goodsReceipts;

/** Σ `column` over the rows of `table` that `where` keeps (0 for none). */
async function sumOf(table: DocumentTable, column: AnyColumn, where: SQL | undefined): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<string | null>`sum(${column})` })
    .from(table as typeof supplierBills)
    .where(where);
  return row?.total == null ? 0 : parseNumeric(row.total);
}

/** How many rows of `table` `where` keeps. */
async function countOf(table: DocumentTable, where: SQL | undefined): Promise<number> {
  const [row] = await getDb()
    .select({ count: count() })
    .from(table as typeof supplierBills)
    .where(where);
  return row?.count ?? 0;
}

/** What the business owes the supplier, from every bill, payment and return (all branches). */
export async function supplierPayableFromDocuments(supplierId: string): Promise<number> {
  const id = supplierId.toLowerCase();
  const [{ currency }, billed, opened, paid, credited, refunded, advanceRefunded] = await Promise.all([
    purchasingSettings(),
    // A void bill owes nothing.
    sumOf(supplierBills, supplierBills.total, and(eq(supplierBills.supplierId, id), ne(supplierBills.status, "void"))),
    // G2: a payable carried over from the old system, until reversed.
    sumOf(openingDues, openingDues.amount, and(eq(openingDues.partyType, "supplier"), eq(openingDues.partyId, id), eq(openingDues.status, "posted"))),
    sumOf(supplierPayments, supplierPayments.amount, and(eq(supplierPayments.supplierId, id), ne(supplierPayments.status, "reversed"))),
    sumOf(purchaseReturns, purchaseReturns.payableCredit, eq(purchaseReturns.supplierId, id)),
    // What the supplier paid back: they no longer hold it.
    sumOf(purchaseReturns, purchaseReturns.refundedAmount, eq(purchaseReturns.supplierId, id)),
    sumOf(supplierPayments, supplierPayments.refundedAmount, and(eq(supplierPayments.supplierId, id), ne(supplierPayments.status, "reversed"))),
  ]);
  return quantizeToCurrency(billed + opened - paid - credited + refunded + advanceRefunded, currency);
}

export interface SupplierPurchaseSummary {
  supplier: { id: string; name: string; paymentTermsDays: number; isActive: boolean };
  /** The business-wide cache, or the viewer's branches' payable when they work at some (G8); null without `suppliers.view_balance`. */
  payable: number | null;
  currency: string;
  /** Within the viewer's branches. */
  openOrders: number;
  unbilledReceipts: number;
  openBills: { count: number; due: number; overdue: number; overdueCount: number };
  advances: number;
  recent: {
    orders: Array<{ id: string; number: string; status: string; total: number; orderDate: string }>;
    bills: Array<{ id: string; number: string; status: string; total: number; dueAmount: number; dueDate: string }>;
    payments: Array<{ id: string; number: string; amount: number; unallocatedAmount: number; paidAt: string }>;
  };
}

/** The supplier page's Purchases tab: what is open with them, and the latest documents. */
export async function supplierPurchaseSummary(supplierId: string, viewer: PurchasingViewer): Promise<SupplierPurchaseSummary> {
  const supplier = OBJECT_ID.test(supplierId) ? await findSupplierForPurchase(supplierId) : null;
  if (!supplier) throw new NotFoundError("Supplier");
  const id = supplierId.toLowerCase();
  const now = new Date();
  const db = getDb();
  const openBillWhere = and(eq(supplierBills.supplierId, id), branchCondition(viewer, supplierBills.locationId), gt(supplierBills.dueAmount, 0));
  const [{ currency }, openOrders, unbilledReceipts, openCount, openDue, overdueCount, overdueDue, advances, orders, bills, payments] = await Promise.all([
    purchasingSettings(),
    countOf(
      purchaseOrders,
      and(eq(purchaseOrders.supplierId, id), branchCondition(viewer, purchaseOrders.locationId), inArray(purchaseOrders.status, ["sent", "partially_received"])),
    ),
    countOf(
      goodsReceipts,
      and(
        eq(goodsReceipts.supplierId, id),
        branchCondition(viewer, goodsReceipts.locationId),
        inArray(goodsReceipts.billingStatus, ["unbilled", "partially_billed"]),
        ne(goodsReceipts.status, "reversed"),
      ),
    ),
    countOf(supplierBills, openBillWhere),
    sumOf(supplierBills, supplierBills.dueAmount, openBillWhere),
    countOf(supplierBills, and(openBillWhere, lt(supplierBills.dueDate, now))),
    sumOf(supplierBills, supplierBills.dueAmount, and(openBillWhere, lt(supplierBills.dueDate, now))),
    sumOf(supplierPayments, supplierPayments.unallocatedAmount, and(eq(supplierPayments.supplierId, id), branchCondition(viewer, supplierPayments.locationId), gt(supplierPayments.unallocatedAmount, 0))),
    db
      .select({ _id: purchaseOrders._id, number: purchaseOrders.number, status: purchaseOrders.status, total: purchaseOrders.total, orderDate: purchaseOrders.orderDate })
      .from(purchaseOrders)
      .where(and(eq(purchaseOrders.supplierId, id), branchCondition(viewer, purchaseOrders.locationId)))
      .orderBy(desc(purchaseOrders.createdAt), desc(sql`${purchaseOrders._id} collate "C"`))
      .limit(5),
    db
      .select({ _id: supplierBills._id, number: supplierBills.number, status: supplierBills.status, total: supplierBills.total, dueAmount: supplierBills.dueAmount, dueDate: supplierBills.dueDate })
      .from(supplierBills)
      .where(and(eq(supplierBills.supplierId, id), branchCondition(viewer, supplierBills.locationId)))
      .orderBy(desc(supplierBills.billDate), desc(sql`${supplierBills._id} collate "C"`))
      .limit(5),
    db
      .select({ _id: supplierPayments._id, number: supplierPayments.number, amount: supplierPayments.amount, unallocatedAmount: supplierPayments.unallocatedAmount, paidAt: supplierPayments.paidAt })
      .from(supplierPayments)
      .where(and(eq(supplierPayments.supplierId, id), branchCondition(viewer, supplierPayments.locationId)))
      .orderBy(desc(supplierPayments.paidAt), desc(sql`${supplierPayments._id} collate "C"`))
      .limit(5),
  ]);
  const q = (value: number) => quantizeToCurrency(value, currency);
  // G8: a viewer limited to some branches reads what those branches owe, not the business-wide cache.
  const payable = viewer.scope.locationIds
    ? ((await supplierPayableWithin(viewer.scope.locationIds, { supplierIds: [supplier.id], currency })).get(supplier.id) ?? 0)
    : supplier.payable;
  return {
    supplier: { id: supplier.id, name: supplier.name, paymentTermsDays: supplier.paymentTermsDays, isActive: supplier.isActive },
    payable,
    currency,
    openOrders,
    unbilledReceipts,
    openBills: { count: openCount, due: q(openDue), overdue: q(overdueDue), overdueCount },
    advances: q(advances),
    recent: {
      orders: orders.map((row) => ({ id: String(row._id), number: row.number, status: row.status, total: row.total, orderDate: row.orderDate.toISOString() })),
      bills: bills.map((row) => ({ id: String(row._id), number: row.number, status: row.status, total: row.total, dueAmount: row.dueAmount, dueDate: row.dueDate.toISOString() })),
      payments: payments.map((row) => ({ id: String(row._id), number: row.number, amount: row.amount, unallocatedAmount: row.unallocatedAmount, paidAt: row.paidAt.toISOString() })),
    },
  };
}

export interface SupplierStatementRow {
  date: string;
  /** G2: `opening` / `opening_reversal` — a payable carried over from the old system, and its reversal. */
  kind: "bill" | "payment" | "reversal" | "return" | "opening" | "opening_reversal" | "bill_void" | "return_refund" | "advance_refund";
  id: string;
  number: string;
  reference?: string;
  /** What the business came to owe (a bill; a reversed payment owed again). */
  billed: number;
  /** What it paid or got credited. */
  settled: number;
  balance: number;
}

/**
 * The supplier's documents in date order with a running balance (the
 * Purchases tab): G2's statement (lib/payables/statements.ts) in the shape
 * the tab reads. A reversed payment shows twice: paid, then owed again. A
 * branch-scoped viewer sees their branches' documents only, so their running
 * balance is theirs, not the business's.
 */
export async function supplierDocumentStatement(
  supplierId: string,
  viewer: PurchasingViewer,
  options: { limit?: number } = {},
): Promise<{ currency: string; rows: SupplierStatementRow[]; balance: number; scoped: boolean }> {
  if (!OBJECT_ID.test(supplierId)) throw new NotFoundError("Supplier");
  const limit = Math.min(1000, Math.max(1, options.limit ?? 500));
  const statement = await supplierStatement(supplierId, viewer);
  const rows = statement.rows.map(
    (row): SupplierStatementRow => ({
      date: row.date,
      kind: row.kind === "payment_reversal" ? "reversal" : row.kind,
      id: row.id,
      number: row.number,
      ...(row.reference ? { reference: row.reference } : {}),
      billed: row.debit,
      settled: row.credit,
      balance: row.balance,
    }),
  );
  return { currency: statement.currency, rows: rows.slice(-limit), balance: statement.closing, scoped: statement.scoped };
}
