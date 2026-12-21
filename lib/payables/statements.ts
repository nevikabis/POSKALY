import "server-only";

import { and, asc, eq, gt, inArray, isNull, ne, or, sql, type AnyColumn } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { addDays, businessDay, dayStart, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  expenses as expensesTable,
  openingDues,
  purchaseReturnRefunds,
  purchaseReturns,
  supplierBills,
  supplierPaymentAllocations,
  supplierPaymentRefunds,
  supplierPayments,
  suppliers as suppliersTable,
} from "@/lib/pg/schema";
import { parseNumeric } from "@/lib/pg/numeric";
import { accountingContext } from "@/lib/accounting/accounting-context";
import {
  addToAging,
  agingBucket,
  daysBetween,
  emptyAging,
  sumAging,
  withRunningBalance,
  type AgingAmounts,
} from "@/lib/accounting/aging";
import { branchCondition, locationNames, OBJECT_ID } from "@/lib/accounting/money-docs";
import { findSupplierForPurchase } from "@/lib/suppliers/suppliers";
import { payablesAsOf, type BranchOf, type PayablesSnapshot } from "@/lib/payables/payables-as-of";

/**
 * What the business owes its suppliers, from the documents themselves (P1's
 * bills, payments and debit notes; G2's reversals and expenses):
 *
 * - **Statement** of one supplier: an opening due carried over from the old
 *   system and bills put their total on, payments and the payable credit of
 *   purchase returns take it off, a reversed payment puts it back (a
 *   reversed opening due takes itself off, a void bill too), money the
 *   supplier paid back (a return's credit, an advance) puts it back on; a running balance (below zero: the supplier holds an
 *   advance or a credit). The closing balance is P1's payable
 *   (`supplierPayableFromDocuments`).
 * - **Aging** (AP): open bills and opening dues by days past their due date, per supplier,
 *   less their advances and unapplied return credits; and the expenses
 *   recorded as not paid yet, apart — together, `accounts_payable` (the
 *   control check: AP = Σ open bill and opening dues − Σ unapplied credits +
 *   Σ unpaid expenses; the advances sit in `supplier_advances`).
 *
 * Scope: a viewer limited to some branches sees their branches' documents
 * only (`scoped: true`).
 */

export type SupplierStatementKind =
  | "opening"
  | "bill"
  | "payment"
  | "payment_reversal"
  | "return"
  | "opening_reversal"
  /** A bill recorded by mistake, undone: it takes its total back off. */
  | "bill_void"
  /** Money the supplier paid back of a return's credit. */
  | "return_refund"
  /** Money the supplier paid back of a payment's advance. */
  | "advance_refund";

export interface SupplierStatementEntry {
  date: string;
  day: string;
  kind: SupplierStatementKind;
  id: string;
  number: string;
  reference?: string;
  location: { id: string; name: string };
  /** What the business came to owe. */
  debit: number;
  /** What it paid, or was credited. */
  credit: number;
  balance: number;
}

export interface SupplierStatement {
  supplier: { id: string; name: string; code: string | null; paymentTermsDays: number };
  currency: string;
  fromDay: string | null;
  toDay: string;
  opening: number;
  rows: SupplierStatementEntry[];
  totals: { debit: number; credit: number };
  closing: number;
  /** Now, whatever the period: open bills by days past due, advances and unapplied credits. */
  aging: AgingAmounts;
  advance: number;
  credits: number;
  scoped: boolean;
}

type Entry = Omit<SupplierStatementEntry, "balance" | "location"> & { at: number; order: number; locationId: string };

const ORDER: Record<SupplierStatementKind, number> = {
  opening: -1,
  bill: 0,
  return: 1,
  payment: 2,
  payment_reversal: 3,
  opening_reversal: 4,
  bill_void: 5,
  return_refund: 6,
  advance_refund: 7,
};

/** A document's id order, as MongoDB returned an unsorted find (ObjectIds in byte order). */
const byId = (column: AnyColumn) => asc(sql`${column} collate "C"`);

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

/** Every movement of what the business owes one supplier, in date order. */
async function supplierEntries(supplierId: string, scope: LocationScope, timezone: string, currency: string): Promise<Entry[]> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const db = getDb();
  const atMine = (column: AnyColumn) => branchCondition(scope, null, column);
  const paymentWhere = and(
    eq(supplierPayments.supplierId, supplierId),
    // A payment counts where its money is: made at the viewer's branches, or paying a bill at one of them.
    scope.locationIds === null
      ? undefined
      : or(
          atMine(supplierPayments.locationId),
          inArray(
            supplierPayments._id,
            db.select({ id: supplierPaymentAllocations.supplierPaymentId }).from(supplierPaymentAllocations).where(atMine(supplierPaymentAllocations.locationId)),
          ),
        ),
  );
  const returnWhere = and(eq(purchaseReturns.supplierId, supplierId), atMine(purchaseReturns.locationId), gt(purchaseReturns.payableCredit, 0));
  const paymentIds = db.select({ id: supplierPayments._id }).from(supplierPayments).where(paymentWhere);
  const [bills, paymentRows, allocationRows, paymentRefundRows, returnRows, returnRefundRows, openings] = await Promise.all([
    db
      .select({
        _id: supplierBills._id,
        number: supplierBills.number,
        supplierReference: supplierBills.supplierReference,
        billDate: supplierBills.billDate,
        total: supplierBills.total,
        locationId: supplierBills.locationId,
        status: supplierBills.status,
        voidedAt: supplierBills.voidedAt,
        updatedAt: supplierBills.updatedAt,
      })
      .from(supplierBills)
      .where(and(eq(supplierBills.supplierId, supplierId), atMine(supplierBills.locationId)))
      .orderBy(byId(supplierBills._id)),
    db
      .select({
        _id: supplierPayments._id,
        number: supplierPayments.number,
        reference: supplierPayments.reference,
        paidAt: supplierPayments.paidAt,
        amount: supplierPayments.amount,
        status: supplierPayments.status,
        reversedAt: supplierPayments.reversedAt,
        locationId: supplierPayments.locationId,
      })
      .from(supplierPayments)
      .where(paymentWhere)
      .orderBy(byId(supplierPayments._id)),
    db
      .select({
        paymentId: supplierPaymentAllocations.supplierPaymentId,
        amount: supplierPaymentAllocations.amount,
        at: supplierPaymentAllocations.at,
        locationId: supplierPaymentAllocations.locationId,
      })
      .from(supplierPaymentAllocations)
      .where(inArray(supplierPaymentAllocations.supplierPaymentId, paymentIds))
      .orderBy(asc(supplierPaymentAllocations.supplierPaymentId), asc(supplierPaymentAllocations.position)),
    db
      .select({ paymentId: supplierPaymentRefunds.supplierPaymentId, amount: supplierPaymentRefunds.amount, at: supplierPaymentRefunds.at, reference: supplierPaymentRefunds.reference })
      .from(supplierPaymentRefunds)
      .where(inArray(supplierPaymentRefunds.supplierPaymentId, paymentIds))
      .orderBy(asc(supplierPaymentRefunds.supplierPaymentId), asc(supplierPaymentRefunds.position)),
    db
      .select({
        _id: purchaseReturns._id,
        number: purchaseReturns.number,
        goodsReceiptNumber: purchaseReturns.goodsReceiptNumber,
        returnedAt: purchaseReturns.returnedAt,
        payableCredit: purchaseReturns.payableCredit,
        locationId: purchaseReturns.locationId,
      })
      .from(purchaseReturns)
      .where(returnWhere)
      .orderBy(byId(purchaseReturns._id)),
    db
      .select({ returnId: purchaseReturnRefunds.purchaseReturnId, amount: purchaseReturnRefunds.amount, at: purchaseReturnRefunds.at, reference: purchaseReturnRefunds.reference })
      .from(purchaseReturnRefunds)
      .where(inArray(purchaseReturnRefunds.purchaseReturnId, db.select({ id: purchaseReturns._id }).from(purchaseReturns).where(returnWhere)))
      .orderBy(asc(purchaseReturnRefunds.purchaseReturnId), asc(purchaseReturnRefunds.position)),
    db
      .select({
        _id: openingDues._id,
        number: openingDues.number,
        reference: openingDues.reference,
        date: openingDues.date,
        amount: openingDues.amount,
        status: openingDues.status,
        reversedAt: openingDues.reversedAt,
        locationId: openingDues.locationId,
      })
      .from(openingDues)
      .where(and(eq(openingDues.partyType, "supplier"), eq(openingDues.partyId, supplierId), atMine(openingDues.locationId)))
      .orderBy(byId(openingDues._id)),
  ]);
  const allocationsOf = grouped(allocationRows, (row) => row.paymentId);
  const paymentRefundsOf = grouped(paymentRefundRows, (row) => row.paymentId);
  const returnRefundsOf = grouped(returnRefundRows, (row) => row.returnId);
  const payments = paymentRows.map((payment) => ({ ...payment, allocations: allocationsOf.get(payment._id) ?? [], refunds: paymentRefundsOf.get(payment._id) ?? [] }));
  const returns = returnRows.map((ret) => ({ ...ret, refunds: returnRefundsOf.get(ret._id) ?? [] }));
  const entries: Entry[] = [];
  const push = (entry: Omit<Entry, "day" | "order" | "date">) =>
    entries.push({ ...entry, date: new Date(entry.at).toISOString(), day: businessDay(new Date(entry.at), timezone), order: ORDER[entry.kind] });
  for (const opening of openings) {
    const base = { id: String(opening._id), number: opening.number, ...(opening.reference ? { reference: opening.reference } : {}), locationId: String(opening.locationId) };
    push({ ...base, kind: "opening", at: new Date(opening.date).getTime(), debit: q(opening.amount), credit: 0 });
    if (opening.status === "reversed" && opening.reversedAt) {
      // Reversed on its own date, as its journal is.
      push({ ...base, kind: "opening_reversal", at: new Date(opening.date).getTime(), debit: 0, credit: q(opening.amount) });
    }
  }
  for (const bill of bills) {
    push({
      kind: "bill",
      id: String(bill._id),
      number: bill.number,
      ...(bill.supplierReference ? { reference: bill.supplierReference } : {}),
      locationId: String(bill.locationId),
      at: new Date(bill.billDate).getTime(),
      debit: q(bill.total),
      credit: 0,
    });
    if (bill.status === "void") {
      // Voided when it was (as its journal's reversal is dated).
      push({
        kind: "bill_void",
        id: String(bill._id),
        number: bill.number,
        ...(bill.supplierReference ? { reference: bill.supplierReference } : {}),
        locationId: String(bill.locationId),
        at: new Date(bill.voidedAt ?? bill.updatedAt).getTime(),
        debit: 0,
        credit: q(bill.total),
      });
    }
  }
  // Limited to some branches, a payment takes off what it paid at them (RV-REL-C M6): made at one of
  // them, its amount less what it paid at the others; made elsewhere, what it paid here, when it did.
  // An allocation made before G2 names no branch: it is the payment's.
  const mine = (id: unknown) => scope.locationIds === null || scope.locationIds.includes(String(id));
  for (const payment of payments) {
    const base = { id: String(payment._id), number: payment.number, ...(payment.reference ? { reference: payment.reference } : {}), locationId: String(payment.locationId) };
    const branchOf = (row: { locationId?: unknown }) => row.locationId ?? payment.locationId;
    const parts = mine(payment.locationId)
      ? [{ at: new Date(payment.paidAt).getTime(), amount: q(payment.amount - (payment.allocations ?? []).filter((row) => !mine(branchOf(row))).reduce((sum, row) => sum + row.amount, 0)) }]
      : (payment.allocations ?? []).filter((row) => mine(branchOf(row))).map((row) => ({ at: new Date(row.at).getTime(), amount: q(row.amount) }));
    for (const part of parts) {
      if (!(part.amount > 0)) continue;
      push({ ...base, kind: "payment", at: part.at, debit: 0, credit: part.amount });
      if (payment.status === "reversed" && payment.reversedAt) {
        push({ ...base, kind: "payment_reversal", at: new Date(payment.reversedAt).getTime(), debit: part.amount, credit: 0 });
      }
    }
    // What the supplier paid back of the advance came into the payment's branch.
    if (mine(payment.locationId)) {
      for (const refund of payment.refunds ?? []) {
        push({
          ...base,
          ...(refund.reference ? { reference: refund.reference } : {}),
          kind: "advance_refund",
          at: new Date(refund.at).getTime(),
          debit: q(refund.amount),
          credit: 0,
        });
      }
    }
  }
  for (const ret of returns) {
    const base = { id: String(ret._id), number: ret.number, locationId: String(ret.locationId) };
    push({ ...base, kind: "return", reference: ret.goodsReceiptNumber, at: new Date(ret.returnedAt).getTime(), debit: 0, credit: q(ret.payableCredit) });
    for (const refund of ret.refunds ?? []) {
      push({
        ...base,
        kind: "return_refund",
        reference: refund.reference ?? ret.goodsReceiptNumber,
        at: new Date(refund.at).getTime(),
        debit: q(refund.amount),
        credit: 0,
      });
    }
  }
  return entries.sort((a, b) => a.at - b.at || a.order - b.order || a.number.localeCompare(b.number));
}

export async function supplierStatement(
  supplierId: string,
  viewer: { scope: LocationScope },
  options: { fromDay?: string | null; toDay?: string | null } = {},
): Promise<SupplierStatement> {
  if (options.fromDay && !isDay(options.fromDay)) throw new ValidationError({ from: ["Choose a date"] });
  if (options.toDay && !isDay(options.toDay)) throw new ValidationError({ to: ["Choose a date"] });
  if (options.fromDay && options.toDay && options.fromDay > options.toDay) throw new ValidationError({ from: ["The first day is after the last"] });
  const supplier = OBJECT_ID.test(supplierId) ? await findSupplierForPurchase(supplierId) : null;
  if (!supplier) throw new NotFoundError("Supplier");
  const { timezone, currency } = await accountingContext();
  const toDay = options.toDay ?? businessDay(new Date(), timezone);
  const fromDay = options.fromDay ?? null;
  const [entries, aging] = await Promise.all([
    supplierEntries(supplierId.toLowerCase(), viewer.scope, timezone, currency),
    payablesAging(viewer, { supplierId }),
  ]);
  const before = entries.filter((entry) => fromDay !== null && entry.day < fromDay);
  const within = entries.filter((entry) => (fromDay === null || entry.day >= fromDay) && entry.day <= toDay);
  const opening = quantizeToCurrency(before.reduce((sum, entry) => sum + entry.debit - entry.credit, 0), currency);
  const names = await locationNames(within.map((entry) => entry.locationId));
  const rows = withRunningBalance(
    within.map(({ at: _at, order: _order, locationId, ...entry }) => ({ ...entry, location: { id: locationId, name: names.get(locationId) ?? "" } })),
    opening,
    currency,
  );
  const debit = quantizeToCurrency(within.reduce((sum, entry) => sum + entry.debit, 0), currency);
  const credit = quantizeToCurrency(within.reduce((sum, entry) => sum + entry.credit, 0), currency);
  const row = aging.rows[0];
  return {
    supplier: { id: supplier.id, name: supplier.name, code: supplier.code ?? null, paymentTermsDays: supplier.paymentTermsDays },
    currency,
    fromDay,
    toDay,
    opening,
    rows,
    totals: { debit, credit },
    closing: quantizeToCurrency(opening + debit - credit, currency),
    aging: row?.aging ?? emptyAging(),
    advance: row?.advance ?? 0,
    credits: row?.credits ?? 0,
    scoped: viewer.scope.locationIds !== null,
  };
}

export interface PayablesAgingRow {
  supplier: { id: string; name: string; code: string | null };
  aging: AgingAmounts;
  /** Payments not allocated to a bill yet. */
  advance: number;
  /** Purchase returns' credit no bill took. */
  credits: number;
  /** What the business owes them after both. */
  net: number;
  bills: number;
  /** Opening dues still owed (carried over from the old system; absent: none). */
  openingDues?: number;
  oldestDueDay: string | null;
}

export interface PayablesAging {
  currency: string;
  asOfDay: string;
  rows: PayablesAgingRow[];
  /** Expenses recorded as not paid yet (a payable with no supplier), by days since their date. */
  expenses: { aging: AgingAmounts; count: number };
  totals: { aging: AgingAmounts; advance: number; credits: number; net: number };
  scoped: boolean;
}

/**
 * Money review gap 4: the as-of day a Payables screen, API or file asked for
 * — null for none or today; a day after today is refused (400 on `field`),
 * as no aging of the future exists.
 */
export async function payablesAsOfDay(asOf: string | null | undefined, field = "asOf"): Promise<string | null> {
  if (!asOf) return null;
  if (!isDay(asOf)) throw new ValidationError({ [field]: ["Choose a date"] });
  const { timezone } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  if (asOf > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
  return asOf < today ? asOf : null;
}

/** Today's open bills, opening dues, advances, credits and unpaid expenses, from the documents' own open amounts. */
async function openPayables(branchOf: BranchOf, supplierId: string | null): Promise<PayablesSnapshot> {
  const db = getDb();
  const [bills, openings, advances, credits, expenses] = await Promise.all([
    db
      .select({ _id: supplierBills._id, supplierId: supplierBills.supplierId, dueDate: supplierBills.dueDate, dueAmount: supplierBills.dueAmount })
      .from(supplierBills)
      .where(and(branchOf(supplierBills.locationId), supplierId ? eq(supplierBills.supplierId, supplierId) : undefined, gt(supplierBills.dueAmount, 0)))
      .orderBy(byId(supplierBills._id)),
    db
      .select({ _id: openingDues._id, partyId: openingDues.partyId, dueDay: openingDues.dueDay, due: openingDues.due })
      .from(openingDues)
      .where(
        and(
          branchOf(openingDues.locationId),
          eq(openingDues.partyType, "supplier"),
          eq(openingDues.status, "posted"),
          gt(openingDues.due, 0),
          supplierId ? eq(openingDues.partyId, supplierId) : undefined,
        ),
      )
      .orderBy(byId(openingDues._id)),
    db
      .select({ _id: supplierPayments.supplierId, total: sql<string>`sum(${supplierPayments.unallocatedAmount})` })
      .from(supplierPayments)
      .where(
        and(
          branchOf(supplierPayments.locationId),
          supplierId ? eq(supplierPayments.supplierId, supplierId) : undefined,
          ne(supplierPayments.status, "reversed"),
          gt(supplierPayments.unallocatedAmount, 0),
        ),
      )
      .groupBy(supplierPayments.supplierId)
      .orderBy(byId(supplierPayments.supplierId)),
    db
      .select({ _id: purchaseReturns.supplierId, total: sql<string>`sum(${purchaseReturns.unappliedCredit})` })
      .from(purchaseReturns)
      .where(and(branchOf(purchaseReturns.locationId), supplierId ? eq(purchaseReturns.supplierId, supplierId) : undefined, gt(purchaseReturns.unappliedCredit, 0)))
      .groupBy(purchaseReturns.supplierId)
      .orderBy(byId(purchaseReturns.supplierId)),
    supplierId
      ? Promise.resolve([] as PayablesSnapshot["expenses"])
      : db
          .select({ _id: expensesTable._id, day: expensesTable.day, amount: expensesTable.amount })
          .from(expensesTable)
          .where(
            and(
              branchOf(expensesTable.locationId),
              eq(expensesTable.status, "active"),
              isNull(expensesTable.paidAccountId),
              // `settlement: null`: no later payment recorded.
              isNull(expensesTable.settlementSeq),
            ),
          )
          .orderBy(byId(expensesTable._id)),
  ]);
  return {
    bills,
    openings,
    advances: advances.map((row) => ({ _id: row._id, total: parseNumeric(row.total) })),
    credits: credits.map((row) => ({ _id: row._id, total: parseNumeric(row.total) })),
    expenses,
  };
}

/**
 * Open bills and opening dues by days past due, per supplier, with their advances
 * and unapplied credits; unpaid expenses apart. Optionally one branch or one
 * supplier (then no expenses). Biggest debts first.
 *
 * As of today, from the documents' open dues; as of a past day (`asOfDay`,
 * R7), rebuilt from their dated history (payables-as-of.ts), so the aging
 * of a closed month never moves.
 */
export async function payablesAging(
  viewer: { scope: LocationScope },
  options: { locationId?: string | null; supplierId?: string | null; asOfDay?: string | null } = {},
): Promise<PayablesAging> {
  const { timezone, currency } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const asOfDay = options.asOfDay && isDay(options.asOfDay) && options.asOfDay < today ? options.asOfDay : today;
  const branchOf: BranchOf = (column) => branchCondition(viewer.scope, options.locationId ?? null, column);
  const supplierId = options.supplierId && OBJECT_ID.test(options.supplierId) ? options.supplierId.toLowerCase() : null;
  const { bills, openings, advances, credits, expenses } =
    asOfDay < today
      ? await payablesAsOf({ branchOf, supplierId, withExpenses: !supplierId, end: dayStart(addDays(asOfDay, 1), timezone), asOfDay, currency })
      : await openPayables(branchOf, supplierId);
  const bySupplier = new Map<string, { aging: AgingAmounts; advance: number; credits: number; bills: number; openingDues: number; oldestDueDay: string | null }>();
  const rowOf = (id: string) => {
    let row = bySupplier.get(id);
    if (!row) bySupplier.set(id, (row = { aging: emptyAging(), advance: 0, credits: 0, bills: 0, openingDues: 0, oldestDueDay: null }));
    return row;
  };
  for (const opening of openings) {
    const row = rowOf(String(opening.partyId));
    addToAging(row.aging, agingBucket(daysBetween(opening.dueDay, asOfDay), { fromDue: true }), opening.due, currency);
    row.openingDues += 1;
    if (!row.oldestDueDay || opening.dueDay < row.oldestDueDay) row.oldestDueDay = opening.dueDay;
  }
  for (const bill of bills) {
    const row = rowOf(String(bill.supplierId));
    const dueDay = businessDay(new Date(bill.dueDate), timezone);
    addToAging(row.aging, agingBucket(daysBetween(dueDay, asOfDay), { fromDue: true }), bill.dueAmount, currency);
    row.bills += 1;
    if (!row.oldestDueDay || dueDay < row.oldestDueDay) row.oldestDueDay = dueDay;
  }
  for (const advance of advances) rowOf(String(advance._id)).advance = quantizeToCurrency(advance.total, currency);
  for (const credit of credits) rowOf(String(credit._id)).credits = quantizeToCurrency(credit.total, currency);
  const suppliers = bySupplier.size
    ? await getDb()
        .select({ _id: suppliersTable._id, name: suppliersTable.name, code: suppliersTable.code })
        .from(suppliersTable)
        .where(inArray(suppliersTable._id, [...bySupplier.keys()]))
    : [];
  const supplierById = new Map(suppliers.map((row) => [String(row._id), row]));
  const rows: PayablesAgingRow[] = [...bySupplier.entries()]
    .map(([id, row]) => ({
      supplier: { id, name: supplierById.get(id)?.name ?? "", code: supplierById.get(id)?.code ?? null },
      aging: row.aging,
      advance: row.advance,
      credits: row.credits,
      net: quantizeToCurrency(row.aging.total - row.advance - row.credits, currency),
      bills: row.bills,
      openingDues: row.openingDues,
      oldestDueDay: row.oldestDueDay,
    }))
    .sort((a, b) => b.net - a.net || a.supplier.name.localeCompare(b.supplier.name));
  const expenseAging = emptyAging();
  for (const expense of expenses) {
    addToAging(expenseAging, agingBucket(daysBetween(expense.day, asOfDay), { fromDue: true }), expense.amount, currency);
  }
  const advance = quantizeToCurrency(rows.reduce((sum, row) => sum + row.advance, 0), currency);
  const creditTotal = quantizeToCurrency(rows.reduce((sum, row) => sum + row.credits, 0), currency);
  const aging = sumAging([...rows.map((row) => row.aging), expenseAging], currency);
  return {
    currency,
    asOfDay,
    rows,
    expenses: { aging: expenseAging, count: expenses.length },
    totals: { aging, advance, credits: creditTotal, net: quantizeToCurrency(aging.total - advance - creditTotal, currency) },
    scoped: viewer.scope.locationIds !== null,
  };
}
