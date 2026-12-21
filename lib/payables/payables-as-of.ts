import "server-only";

import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  expenses as expensesTable,
  openingDues,
  purchaseReturnApplications,
  purchaseReturnRefunds,
  purchaseReturns,
  supplierBillCredits,
  supplierBillPayments,
  supplierBills,
  supplierPaymentAllocations,
  supplierPaymentRefunds,
  supplierPayments,
} from "@/lib/pg/schema";

/**
 * R7 (G8): what the business owed its suppliers at the end of a past day,
 * rebuilt from the documents' own dated history — never from today's
 * `dueAmount` caches:
 *
 * - a bill dated before then owed its total less the payments on it made
 *   before then (unless reversed before then) and the return credits taken
 *   off it before then; one voided before then owed nothing;
 * - an opening due owed its amount less the payments applied to it before
 *   then; one reversed before then owed nothing;
 * - an advance is a payment made before then (not reversed before then),
 *   less what it had been applied to or refunded by then;
 * - a return credit is a purchase return made before then, less what had
 *   been taken off bills or refunded by then;
 * - an expense recorded as not paid, dated by then, still unpaid then (not
 *   voided before then).
 *
 * A bill whose due is 0 today and that has not changed since `end` owed
 * nothing then either, so only the open ones and the ones touched since are
 * read (`updated_at`).
 */

export interface PayablesSnapshot {
  bills: Array<{ _id: string; supplierId: string; dueDate: Date; dueAmount: number }>;
  openings: Array<{ _id: string; partyId: string; dueDay: string; due: number }>;
  advances: Array<{ _id: string; total: number }>;
  credits: Array<{ _id: string; total: number }>;
  expenses: Array<{ _id: string; day: string; amount: number }>;
}

/** A branch condition on a table's branch column (`branchCondition` for the viewer); undefined: every branch. */
export type BranchOf = (column: AnyColumn) => SQL | undefined;

const before = (at: Date | null | undefined, end: Date) => Boolean(at) && at! < end;

/** Rows grouped under their parent's id, each group in the order read. */
function grouped<T>(rows: readonly T[], parentOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const key = parentOf(row);
    const list = out.get(key);
    if (list) list.push(row);
    else out.set(key, [row]);
  }
  return out;
}

/** A document's id order, as MongoDB returned an unsorted find (ObjectIds in byte order). */
const byId = (column: AnyColumn) => asc(sql`${column} collate "C"`);

export async function payablesAsOf(params: {
  /** The branch condition on each table's branch column. */
  branchOf: BranchOf;
  supplierId: string | null;
  /** Unpaid expenses too (not when one supplier is asked for). */
  withExpenses: boolean;
  /** The first instant after the day read. */
  end: Date;
  /** That day, as a business day. */
  asOfDay: string;
  currency: string;
}): Promise<PayablesSnapshot> {
  const { branchOf, supplierId, end, asOfDay, currency } = params;
  const db = getDb();
  const billWhere = and(
    branchOf(supplierBills.locationId),
    supplierId ? eq(supplierBills.supplierId, supplierId) : undefined,
    lt(supplierBills.billDate, end),
    or(gt(supplierBills.dueAmount, 0), gte(supplierBills.updatedAt, end)),
  );
  const paymentWhere = and(
    branchOf(supplierPayments.locationId),
    supplierId ? eq(supplierPayments.supplierId, supplierId) : undefined,
    lt(supplierPayments.paidAt, end),
    or(ne(supplierPayments.status, "reversed"), gte(supplierPayments.reversedAt, end)),
  );
  const returnWhere = and(
    branchOf(purchaseReturns.locationId),
    supplierId ? eq(purchaseReturns.supplierId, supplierId) : undefined,
    lt(purchaseReturns.returnedAt, end),
    gt(purchaseReturns.payableCredit, 0),
  );
  const billIds = db.select({ id: supplierBills._id }).from(supplierBills).where(billWhere);
  const paymentIds = db.select({ id: supplierPayments._id }).from(supplierPayments).where(paymentWhere);
  const returnIds = db.select({ id: purchaseReturns._id }).from(purchaseReturns).where(returnWhere);

  const [
    billDocs,
    billPayments,
    billCredits,
    openingDocs,
    payments,
    allocations,
    paymentRefunds,
    returns,
    applications,
    returnRefunds,
    expenses,
  ] = await Promise.all([
    db
      .select({
        _id: supplierBills._id,
        supplierId: supplierBills.supplierId,
        dueDate: supplierBills.dueDate,
        total: supplierBills.total,
        status: supplierBills.status,
        voidedAt: supplierBills.voidedAt,
      })
      .from(supplierBills)
      .where(billWhere)
      .orderBy(byId(supplierBills._id)),
    db
      .select({ billId: supplierBillPayments.supplierBillId, amount: supplierBillPayments.amount, at: supplierBillPayments.at, reversedAt: supplierBillPayments.reversedAt })
      .from(supplierBillPayments)
      .where(inArray(supplierBillPayments.supplierBillId, billIds))
      .orderBy(asc(supplierBillPayments.supplierBillId), asc(supplierBillPayments.position)),
    db
      .select({ billId: supplierBillCredits.supplierBillId, amount: supplierBillCredits.amount, at: supplierBillCredits.at })
      .from(supplierBillCredits)
      .where(inArray(supplierBillCredits.supplierBillId, billIds))
      .orderBy(asc(supplierBillCredits.supplierBillId), asc(supplierBillCredits.position)),
    db
      .select({ _id: openingDues._id, partyId: openingDues.partyId, dueDay: openingDues.dueDay, amount: openingDues.amount })
      .from(openingDues)
      .where(
        and(
          branchOf(openingDues.locationId),
          eq(openingDues.partyType, "supplier"),
          supplierId ? eq(openingDues.partyId, supplierId) : undefined,
          lte(openingDues.day, asOfDay),
          or(ne(openingDues.status, "reversed"), gte(openingDues.reversedAt, end)),
        ),
      )
      .orderBy(byId(openingDues._id)),
    db
      .select({ _id: supplierPayments._id, supplierId: supplierPayments.supplierId, amount: supplierPayments.amount })
      .from(supplierPayments)
      .where(paymentWhere)
      .orderBy(byId(supplierPayments._id)),
    db
      .select({
        paymentId: supplierPaymentAllocations.supplierPaymentId,
        openingDueId: supplierPaymentAllocations.openingDueId,
        amount: supplierPaymentAllocations.amount,
        at: supplierPaymentAllocations.at,
      })
      .from(supplierPaymentAllocations)
      .where(inArray(supplierPaymentAllocations.supplierPaymentId, paymentIds))
      .orderBy(asc(supplierPaymentAllocations.supplierPaymentId), asc(supplierPaymentAllocations.position)),
    db
      .select({ paymentId: supplierPaymentRefunds.supplierPaymentId, amount: supplierPaymentRefunds.amount, at: supplierPaymentRefunds.at })
      .from(supplierPaymentRefunds)
      .where(inArray(supplierPaymentRefunds.supplierPaymentId, paymentIds))
      .orderBy(asc(supplierPaymentRefunds.supplierPaymentId), asc(supplierPaymentRefunds.position)),
    db
      .select({ _id: purchaseReturns._id, supplierId: purchaseReturns.supplierId, returnedAt: purchaseReturns.returnedAt, payableCredit: purchaseReturns.payableCredit })
      .from(purchaseReturns)
      .where(returnWhere)
      .orderBy(byId(purchaseReturns._id)),
    db
      .select({ returnId: purchaseReturnApplications.purchaseReturnId, amount: purchaseReturnApplications.amount, at: purchaseReturnApplications.at })
      .from(purchaseReturnApplications)
      .where(inArray(purchaseReturnApplications.purchaseReturnId, returnIds))
      .orderBy(asc(purchaseReturnApplications.purchaseReturnId), asc(purchaseReturnApplications.position)),
    db
      .select({ returnId: purchaseReturnRefunds.purchaseReturnId, amount: purchaseReturnRefunds.amount, at: purchaseReturnRefunds.at })
      .from(purchaseReturnRefunds)
      .where(inArray(purchaseReturnRefunds.purchaseReturnId, returnIds))
      .orderBy(asc(purchaseReturnRefunds.purchaseReturnId), asc(purchaseReturnRefunds.position)),
    params.withExpenses
      ? db
          .select({ _id: expensesTable._id, day: expensesTable.day, amount: expensesTable.amount })
          .from(expensesTable)
          .where(
            and(
              branchOf(expensesTable.locationId),
              lte(expensesTable.day, asOfDay),
              isNull(expensesTable.paidAccountId),
              or(ne(expensesTable.status, "void"), gte(expensesTable.voidedAt, end)),
              // `settlement: null`, or paid only after then.
              or(isNull(expensesTable.settlementSeq), gte(expensesTable.settlementPaidAt, end)),
            ),
          )
          .orderBy(byId(expensesTable._id))
      : Promise.resolve([] as Array<{ _id: string; day: string; amount: number }>),
  ]);

  const paymentsOf = grouped(billPayments, (row) => row.billId);
  const creditsOf = grouped(billCredits, (row) => row.billId);
  const bills = billDocs
    .filter((bill) => !(bill.status === "void" && (!bill.voidedAt || bill.voidedAt < end)))
    .map((bill) => {
      const paid = (paymentsOf.get(bill._id) ?? []).reduce((sum, payment) => sum + (payment.at < end && !before(payment.reversedAt, end) ? payment.amount : 0), 0);
      const credited = (creditsOf.get(bill._id) ?? []).reduce((sum, credit) => sum + (credit.at < end ? credit.amount : 0), 0);
      return { _id: bill._id, supplierId: bill.supplierId, dueDate: bill.dueDate, dueAmount: quantizeToCurrency(Math.max(0, bill.total - paid - credited), currency) };
    })
    .filter((bill) => bill.dueAmount > 0);

  // What the payments made before then had paid on each opening due by then.
  const allocationsOf = grouped(allocations, (row) => row.paymentId);
  const refundsOf = grouped(paymentRefunds, (row) => row.paymentId);
  const paidByOpening = new Map<string, number>();
  const advanceBySupplier = new Map<string, number>();
  for (const payment of payments) {
    let used = 0;
    for (const allocation of allocationsOf.get(payment._id) ?? []) {
      if (!(allocation.at < end)) continue;
      used += allocation.amount;
      if (allocation.openingDueId) paidByOpening.set(allocation.openingDueId, (paidByOpening.get(allocation.openingDueId) ?? 0) + allocation.amount);
    }
    used += (refundsOf.get(payment._id) ?? []).reduce((sum, refund) => sum + (refund.at < end ? refund.amount : 0), 0);
    const left = payment.amount - used;
    if (left > 0.000001) advanceBySupplier.set(payment.supplierId, (advanceBySupplier.get(payment.supplierId) ?? 0) + left);
  }
  const openings = openingDocs
    .map((opening) => ({
      _id: opening._id,
      partyId: opening.partyId,
      dueDay: opening.dueDay,
      due: quantizeToCurrency(Math.max(0, opening.amount - (paidByOpening.get(opening._id) ?? 0)), currency),
    }))
    .filter((opening) => opening.due > 0);

  const applicationsOf = grouped(applications, (row) => row.returnId);
  const returnRefundsOf = grouped(returnRefunds, (row) => row.returnId);
  const creditBySupplier = new Map<string, number>();
  for (const back of returns) {
    // An application with no date was taken with the return itself.
    const applied = (applicationsOf.get(back._id) ?? []).reduce((sum, row) => sum + ((row.at ?? back.returnedAt) < end ? row.amount : 0), 0);
    const refunded = (returnRefundsOf.get(back._id) ?? []).reduce((sum, row) => sum + (row.at < end ? row.amount : 0), 0);
    const left = back.payableCredit - applied - refunded;
    if (left > 0.000001) creditBySupplier.set(back.supplierId, (creditBySupplier.get(back.supplierId) ?? 0) + left);
  }
  const totals = (map: Map<string, number>) =>
    [...map.entries()].map(([id, total]) => ({ _id: id, total: quantizeToCurrency(total, currency) }));
  return { bills, openings, advances: totals(advanceBySupplier), credits: totals(creditBySupplier), expenses };
}
