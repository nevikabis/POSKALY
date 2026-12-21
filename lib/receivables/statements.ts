import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, ne, or, sql, type AnyColumn } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { addDays, businessDay, dayStart, isDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  customerReceiptAllocations,
  customerReceipts,
  customerWriteOffLines,
  customerWriteOffs,
  openingDues,
  saleReturnBalanceRefunds,
  saleReturns,
  saleTenders,
  sales as salesTable,
} from "@/lib/pg/schema";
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
import type { ReceiptViewer } from "@/lib/receivables/customer-receipts";
import { receivablesAsOf, type ReceivablesSnapshot } from "@/lib/receivables/receivables-as-of";
import { customerReceiptsOf, customerWriteOffsOf } from "@/lib/receivables/receipt-records";
import { findCustomerForSale, findCustomersByIds } from "@/lib/customers/customers";

/**
 * What a customer owes, from the documents themselves (D-E19, PLAN §4.7):
 *
 * - **Statement**: every movement of their account in date order with a
 *   running balance — an opening due carried over from the old system and a
 *   sale left owing (credit or deposit) put their due on, a balance collected
 *   at the till, a return's credit against the due, a void's remaining due
 *   and a receipt take it off, a reversed receipt puts it back, a reversed
 *   opening due takes itself off; a due written off takes it off and the
 *   write-off undone puts it back (Money review gap 1). A receipt beyond the
 *   dues takes the balance below zero: the customer's advance, which an
 *   advance paid back brings back up (gap 2). The closing balance is Σ open dues − Σ advances,
 *   which is what `accounts_receivable` less this customer's receipt
 *   advances says in the books (the control check).
 * - **Aging**: the open dues by days past their due day (not yet due, 1–30
 *   days overdue, 31–60, 61–90, over 90 — as Payables read), per customer,
 *   with their advances.
 *
 * Scope: a viewer limited to some branches sees the documents of those
 * branches only (`scoped: true`), so their figures are their branches', not
 * the business's.
 */

export type CustomerStatementKind =
  | "opening"
  | "sale"
  | "balance"
  | "return"
  | "void"
  | "receipt"
  | "receipt_reversal"
  | "opening_reversal"
  // Money review gap 1: a due written off (its own line), and the write-off undone.
  | "write_off"
  | "write_off_reversal"
  // Money review gap 2: part of a receipt's advance paid back, and that refund undone.
  | "advance_refund"
  | "advance_refund_reversal";

export interface CustomerStatementRow {
  date: string;
  day: string;
  kind: CustomerStatementKind;
  /** The document to open: a sale, a return (its sale), a receipt; an opening due's own id (no page of its own). */
  id: string;
  number: string;
  /** The sale a balance, return or void belongs to. */
  saleNumber?: string;
  reference?: string;
  location: { id: string; name: string };
  /** What it put on the account. */
  debit: number;
  /** What it took off. */
  credit: number;
  balance: number;
}

export interface CustomerStatement {
  customer: { id: string; name: string; phone: string | null };
  currency: string;
  fromDay: string | null;
  toDay: string;
  opening: number;
  rows: CustomerStatementRow[];
  totals: { debit: number; credit: number };
  closing: number;
  /** Now, whatever the period: the open dues by age, and the advance not applied yet. */
  aging: AgingAmounts;
  advance: number;
  scoped: boolean;
}

type Entry = Omit<CustomerStatementRow, "balance" | "location"> & { at: number; order: number; locationId: string };

const ORDER: Record<CustomerStatementKind, number> = {
  opening: -1,
  sale: 0,
  balance: 1,
  return: 2,
  void: 3,
  receipt: 4,
  // A settlement's rest comes off right after the receipt it came with.
  write_off: 4.5,
  receipt_reversal: 5,
  write_off_reversal: 5.5,
  opening_reversal: 6,
  advance_refund: 7,
  advance_refund_reversal: 8,
};

function checkDays(fromDay?: string | null, toDay?: string | null): void {
  if (fromDay && !isDay(fromDay)) throw new ValidationError({ from: ["Choose a date"] });
  if (toDay && !isDay(toDay)) throw new ValidationError({ to: ["Choose a date"] });
  if (fromDay && toDay && fromDay > toDay) throw new ValidationError({ from: ["The first day is after the last"] });
}

/**
 * Money review, C2 item 1: the receivables' as-of day is today or a past
 * day, on the business's calendar. The routes refuse a later one; the page
 * (a typed URL) falls back to today, as `receivablesAging` does.
 */
export async function assertAsOfNotFuture(asOfDay: string | null | undefined): Promise<void> {
  if (!asOfDay) return;
  if (!isDay(asOfDay)) throw new ValidationError({ asOf: ["Choose a date"] });
  const { timezone } = await accountingContext();
  if (asOfDay > businessDay(new Date(), timezone)) throw new ValidationError({ asOf: ["Choose today or an earlier day"] });
}

/** Every movement of a customer's account, from their opening dues, sales, returns and receipts. */
async function customerEntries(customerId: string, viewer: ReceiptViewer, timezone: string, currency: string): Promise<Entry[]> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const db = getDb();
  const atMine = (column: AnyColumn) => branchCondition(viewer.scope, null, column);
  const scoped = viewer.scope.locationIds !== null;
  const saleWhere = and(eq(salesTable.customerId, customerId), atMine(salesTable.locationId));
  const saleIds = db.select({ id: salesTable._id }).from(salesTable).where(saleWhere);
  const [sales, tenderRows, receiptRows, openings, writeOffRows, returns] = await Promise.all([
    db
      .select({
        _id: salesTable._id,
        number: salesTable.number,
        soldAt: salesTable.soldAt,
        total: salesTable.total,
        status: salesTable.status,
        voidedAt: salesTable.voidedAt,
        due: salesTable.due,
        locationId: salesTable.locationId,
      })
      .from(salesTable)
      .where(saleWhere)
      .orderBy(asc(sql`${salesTable._id} collate "C"`)),
    db
      .select({ saleId: saleTenders.saleId, kind: saleTenders.kind, amount: saleTenders.amount, requestId: saleTenders.requestId, collectedAt: saleTenders.collectedAt })
      .from(saleTenders)
      .where(inArray(saleTenders.saleId, saleIds))
      .orderBy(asc(saleTenders.saleId), asc(saleTenders.position)),
    db
      .select()
      .from(customerReceipts)
      .where(
        and(
          eq(customerReceipts.customerId, customerId),
          // A receipt counts where its money is: taken at the viewer's branches, or paying a due at one of them.
          scoped
            ? or(
                atMine(customerReceipts.locationId),
                inArray(
                  customerReceipts._id,
                  db.select({ id: customerReceiptAllocations.receiptId }).from(customerReceiptAllocations).where(atMine(customerReceiptAllocations.locationId)),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(asc(sql`${customerReceipts._id} collate "C"`)),
    db
      .select({
        _id: openingDues._id,
        number: openingDues.number,
        date: openingDues.date,
        amount: openingDues.amount,
        status: openingDues.status,
        reversedAt: openingDues.reversedAt,
        reference: openingDues.reference,
        locationId: openingDues.locationId,
      })
      .from(openingDues)
      .where(and(eq(openingDues.partyType, "customer"), eq(openingDues.partyId, customerId), atMine(openingDues.locationId)))
      .orderBy(asc(sql`${openingDues._id} collate "C"`)),
    db
      .select()
      .from(customerWriteOffs)
      .where(
        and(
          eq(customerWriteOffs.customerId, customerId),
          scoped
            ? inArray(customerWriteOffs._id, db.select({ id: customerWriteOffLines.writeOffId }).from(customerWriteOffLines).where(atMine(customerWriteOffLines.locationId)))
            : undefined,
        ),
      )
      .orderBy(asc(sql`${customerWriteOffs._id} collate "C"`)),
    db
      .select({
        number: saleReturns.number,
        saleId: saleReturns.saleId,
        saleNumber: saleReturns.saleNumber,
        returnedAt: saleReturns.returnedAt,
        total: saleReturns.total,
        refundAmount: saleReturns.refundAmount,
        balances: sql<string>`coalesce((select sum(${saleReturnBalanceRefunds.amount}) from ${saleReturnBalanceRefunds} where ${saleReturnBalanceRefunds.returnId} = ${saleReturns._id}), 0)`,
        locationId: saleReturns.locationId,
      })
      .from(saleReturns)
      .where(inArray(saleReturns.saleId, saleIds))
      .orderBy(asc(sql`${saleReturns._id} collate "C"`)),
  ]);
  const [receipts, writeOffs] = await Promise.all([customerReceiptsOf(receiptRows, db), customerWriteOffsOf(writeOffRows, db)]);
  const tendersOf = new Map<string, typeof tenderRows>();
  for (const tender of tenderRows) tendersOf.set(tender.saleId, [...(tendersOf.get(tender.saleId) ?? []), tender]);
  const entries: Entry[] = [];
  const push = (entry: Omit<Entry, "day" | "order">) =>
    entries.push({ ...entry, day: businessDay(new Date(entry.at), timezone), order: ORDER[entry.kind] });

  for (const sale of sales) {
    const at = new Date(sale.soldAt).getTime();
    const tenders = tendersOf.get(sale._id) ?? [];
    const paidAtSale = q(tenders.filter((tender) => (tender.kind ?? "sale") === "sale").reduce((sum, tender) => sum + tender.amount, 0));
    const dueAtSale = q(sale.total - paidAtSale);
    if (!(dueAtSale > 0)) continue;
    const base = { id: String(sale._id), number: sale.number, saleNumber: sale.number, locationId: String(sale.locationId) };
    push({ ...base, kind: "sale", date: new Date(at).toISOString(), at, debit: dueAtSale, credit: 0 });
    const collected = new Map<string, { at: number; amount: number }>();
    for (const tender of tenders.filter((row) => row.kind === "balance")) {
      const key = tender.requestId ?? new Date(tender.collectedAt).toISOString();
      const current = collected.get(key) ?? { at: new Date(tender.collectedAt).getTime(), amount: 0 };
      collected.set(key, { at: current.at, amount: q(current.amount + tender.amount) });
    }
    for (const row of collected.values()) {
      push({ ...base, kind: "balance", date: new Date(row.at).toISOString(), at: row.at, debit: 0, credit: row.amount });
    }
    if (sale.status === "voided" && sale.voidedAt && sale.due > 0) {
      const voided = new Date(sale.voidedAt).getTime();
      push({ ...base, kind: "void", date: new Date(voided).toISOString(), at: voided, debit: 0, credit: q(sale.due) });
    }
  }
  const sold = new Set(sales.map((sale) => String(sale._id)));
  for (const ret of returns) {
    if (!sold.has(String(ret.saleId))) continue;
    const balances = q(Number(ret.balances));
    const offDue = q(ret.total - ret.refundAmount - balances);
    if (!(offDue > 0)) continue;
    const at = new Date(ret.returnedAt).getTime();
    push({
      kind: "return",
      id: String(ret.saleId),
      number: ret.number,
      saleNumber: ret.saleNumber,
      locationId: String(ret.locationId),
      date: new Date(at).toISOString(),
      at,
      debit: 0,
      credit: offDue,
    });
  }
  for (const opening of openings) {
    const at = new Date(opening.date).getTime();
    const base = { id: String(opening._id), number: opening.number, ...(opening.reference ? { reference: opening.reference } : {}), locationId: String(opening.locationId) };
    push({ ...base, kind: "opening", date: new Date(at).toISOString(), at, debit: q(opening.amount), credit: 0 });
    // Reversed on its own date, as its journal is: the statement reads the books.
    if (opening.status === "reversed" && opening.reversedAt) {
      push({ ...base, kind: "opening_reversal", date: new Date(at).toISOString(), at, debit: 0, credit: q(opening.amount) });
    }
  }
  // For someone limited to some branches a receipt and its dues can sit at different branches: the
  // statement takes off what the receipt took at those branches (RV-REL-C M6). Taken at one of them:
  // its amount less what it paid at the others. Taken elsewhere: what it paid at these branches, when it did.
  const mine = (id: unknown) => viewer.scope.locationIds === null || viewer.scope.locationIds.includes(String(id));
  for (const receipt of receipts) {
    const base = { id: String(receipt._id), number: receipt.number, ...(receipt.reference ? { reference: receipt.reference } : {}), locationId: String(receipt.locationId) };
    const parts = mine(receipt.locationId)
      ? [{ at: new Date(receipt.receivedAt).getTime(), amount: q(receipt.amount - (receipt.allocations ?? []).filter((row) => !mine(row.locationId)).reduce((sum, row) => sum + row.amount, 0)) }]
      : (receipt.allocations ?? []).filter((row) => mine(row.locationId)).map((row) => ({ at: new Date(row.at).getTime(), amount: q(row.amount) }));
    for (const part of parts) {
      if (!(part.amount > 0)) continue;
      push({ ...base, kind: "receipt", date: new Date(part.at).toISOString(), at: part.at, debit: 0, credit: part.amount });
      if (receipt.status === "reversed" && receipt.reversedAt) {
        const reversed = new Date(receipt.reversedAt).getTime();
        push({ ...base, kind: "receipt_reversal", date: new Date(reversed).toISOString(), at: reversed, debit: part.amount, credit: 0 });
      }
    }
    // Money review gap 2: an advance paid back puts it back toward zero (it was credited at the receipt's branch).
    if (!mine(receipt.locationId)) continue;
    for (const refund of receipt.refunds ?? []) {
      const refundBase = { id: String(receipt._id), number: receipt.number, ...(refund.reference ? { reference: refund.reference } : {}), locationId: String(receipt.locationId) };
      const paid = new Date(refund.at).getTime();
      push({ ...refundBase, kind: "advance_refund", date: new Date(paid).toISOString(), at: paid, debit: q(refund.amount), credit: 0 });
      if (refund.reversedAt) {
        const undone = new Date(refund.reversedAt).getTime();
        push({ ...refundBase, kind: "advance_refund_reversal", date: new Date(undone).toISOString(), at: undone, debit: 0, credit: q(refund.amount) });
      }
    }
  }
  // Money review gap 1: each due written off, its own line (at the due's branch), and put back once undone.
  for (const writeOff of writeOffs) {
    for (const row of writeOff.lines.filter((line) => mine(line.locationId))) {
      const base = {
        id: String(row.saleId ?? row.openingDueId),
        number: row.number,
        ...(row.saleId ? { saleNumber: row.number } : {}),
        reference: writeOff.reason,
        locationId: String(row.locationId),
      };
      const at = new Date(writeOff.writtenOffAt).getTime();
      push({ ...base, kind: "write_off", date: new Date(at).toISOString(), at, debit: 0, credit: q(row.amount) });
      if (writeOff.status === "reversed" && writeOff.reversedAt) {
        const undone = new Date(writeOff.reversedAt).getTime();
        push({ ...base, kind: "write_off_reversal", date: new Date(undone).toISOString(), at: undone, debit: q(row.amount), credit: 0 });
      }
    }
  }
  return entries.sort((a, b) => a.at - b.at || a.order - b.order || a.number.localeCompare(b.number));
}

/** A customer's statement for a period of business days (none: from the first document to today). */
export async function customerStatement(
  customerId: string,
  viewer: ReceiptViewer,
  options: { fromDay?: string | null; toDay?: string | null } = {},
): Promise<CustomerStatement> {
  checkDays(options.fromDay, options.toDay);
  const customer = OBJECT_ID.test(customerId) ? await findCustomerForSale(customerId) : null;
  if (!customer) throw new NotFoundError("Customer");
  const { timezone, currency } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const toDay = options.toDay ?? today;
  const fromDay = options.fromDay ?? null;
  const id = customerId.toLowerCase();
  const [entries, aging] = await Promise.all([customerEntries(id, viewer, timezone, currency), receivablesAging(viewer, { customerId })]);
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
    customer: { id: customer.id, name: customer.name, phone: customer.phone ?? null },
    currency,
    fromDay,
    toDay,
    opening,
    rows,
    totals: { debit, credit },
    closing: quantizeToCurrency(opening + debit - credit, currency),
    aging: row?.aging ?? emptyAging(),
    advance: row?.advance ?? 0,
    scoped: viewer.scope.locationIds !== null,
  };
}

export interface ReceivablesAgingRow {
  customer: { id: string; name: string; phone: string | null };
  aging: AgingAmounts;
  /** Receipts not applied to a sale yet. */
  advance: number;
  /** What they owe after their advance. */
  net: number;
  sales: number;
  /** Opening dues still owed (carried over from the old system; absent: none). */
  openingDues?: number;
  oldestDay: string | null;
  /**
   * The due day of their oldest overdue due (Money review, C2 item 3): what
   * the reminders count from, so a customer still within their payment
   * terms is never reminded. Null when nothing is overdue.
   */
  oldestDueDay: string | null;
  /** Whether they have an email address ("Send statement", C2 item 4) — never the address itself. */
  hasEmail: boolean;
}

export interface ReceivablesAging {
  currency: string;
  asOfDay: string;
  rows: ReceivablesAgingRow[];
  totals: { aging: AgingAmounts; advance: number; net: number };
  scoped: boolean;
}

/** Today's open dues and receipt advances, from the documents' own `due` and `unallocated_amount`. */
async function openReceivables(branchOf: (column: AnyColumn) => ReturnType<typeof branchCondition>, customerId: string | null): Promise<ReceivablesSnapshot> {
  const db = getDb();
  const [sales, openings, advances] = await Promise.all([
    db
      .select({ _id: salesTable._id, customerId: salesTable.customerId, soldAt: salesTable.soldAt, due: salesTable.due })
      .from(salesTable)
      .where(
        and(
          branchOf(salesTable.locationId),
          ne(salesTable.status, "voided"),
          gt(salesTable.due, 0),
          customerId ? eq(salesTable.customerId, customerId) : isNotNull(salesTable.customerId),
        ),
      ),
    db
      .select({ _id: openingDues._id, partyId: openingDues.partyId, day: openingDues.day, dueDay: openingDues.dueDay, due: openingDues.due })
      .from(openingDues)
      .where(
        and(
          branchOf(openingDues.locationId),
          eq(openingDues.partyType, "customer"),
          eq(openingDues.status, "posted"),
          gt(openingDues.due, 0),
          customerId ? eq(openingDues.partyId, customerId) : undefined,
        ),
      ),
    db
      .select({ _id: customerReceipts.customerId, total: sql<string>`sum(${customerReceipts.unallocatedAmount})` })
      .from(customerReceipts)
      .where(
        and(
          branchOf(customerReceipts.locationId),
          customerId ? eq(customerReceipts.customerId, customerId) : undefined,
          eq(customerReceipts.status, "posted"),
          gt(customerReceipts.unallocatedAmount, 0),
        ),
      )
      .groupBy(customerReceipts.customerId),
  ]);
  return {
    sales: sales.map((sale) => ({ ...sale, customerId: sale.customerId! })),
    openings,
    advances: advances.map((row) => ({ _id: row._id, total: Number(row.total) })),
  };
}

/**
 * Open dues (credit and deposit sales still owed, not voided, and opening
 * dues) by age, per customer, with their receipt advances. Optionally one
 * branch or one customer. Biggest debts first.
 *
 * As of today, from the documents' open dues; as of a past day (`asOfDay`,
 * R7), rebuilt from their dated history (receivables-as-of.ts), so the
 * aging of a closed month never moves. A due ages from its due day: the
 * sale's day plus the customer's payment terms (0: at once), or the opening
 * due's own due day. Money review, C2 item 2: read as Payables are — up to
 * and on its due day a due is "not yet due" (`current`), then 1–30 days
 * overdue, 31–60, 61–90, over 90. A customer without terms owes on the
 * sale's day, so nothing changes for them from the next day on.
 */
export async function receivablesAging(
  viewer: ReceiptViewer,
  options: { locationId?: string | null; customerId?: string | null; asOfDay?: string | null } = {},
): Promise<ReceivablesAging> {
  const { timezone, currency } = await accountingContext();
  const today = businessDay(new Date(), timezone);
  const asOfDay = options.asOfDay && isDay(options.asOfDay) && options.asOfDay < today ? options.asOfDay : today;
  const branchOf = (column: AnyColumn) => branchCondition(viewer.scope, options.locationId ?? null, column);
  const customerId = options.customerId && OBJECT_ID.test(options.customerId) ? options.customerId.toLowerCase() : null;
  const { sales, openings, advances } =
    asOfDay < today
      ? await receivablesAsOf({ branchOf, customerId, end: dayStart(addDays(asOfDay, 1), timezone), asOfDay, currency })
      : await openReceivables(branchOf, customerId);
  // Each customer's payment terms date their dues (read now: a sale keeps no copy of them).
  const customers = await findCustomersByIds([
    ...new Set([...sales.map((sale) => String(sale.customerId)), ...openings.map((opening) => String(opening.partyId)), ...advances.map((row) => String(row._id))]),
  ]);
  type Totals = { aging: AgingAmounts; advance: number; sales: number; openingDues: number; oldestDay: string | null; oldestDueDay: string | null };
  const byCustomer = new Map<string, Totals>();
  const rowOf = (id: string) => {
    let row = byCustomer.get(id);
    if (!row) byCustomer.set(id, (row = { aging: emptyAging(), advance: 0, sales: 0, openingDues: 0, oldestDay: null, oldestDueDay: null }));
    return row;
  };
  // A due made on `day`, owed from `dueDay`: its bucket, and the customer's oldest day and oldest overdue due day.
  const addDue = (row: Totals, day: string, dueDay: string, amount: number) => {
    const late = daysBetween(dueDay, asOfDay);
    addToAging(row.aging, agingBucket(late, { fromDue: true }), amount, currency);
    if (!row.oldestDay || day < row.oldestDay) row.oldestDay = day;
    if (late > 0 && (!row.oldestDueDay || dueDay < row.oldestDueDay)) row.oldestDueDay = dueDay;
  };
  for (const opening of openings) {
    const row = rowOf(String(opening.partyId));
    addDue(row, opening.day, opening.dueDay || opening.day, opening.due);
    row.openingDues += 1;
  }
  for (const sale of sales) {
    const row = rowOf(String(sale.customerId));
    const day = businessDay(new Date(sale.soldAt), timezone);
    addDue(row, day, addDays(day, customers.get(String(sale.customerId))?.paymentTermsDays ?? 0), sale.due);
    row.sales += 1;
  }
  for (const advance of advances) rowOf(String(advance._id)).advance = quantizeToCurrency(advance.total, currency);
  const rows: ReceivablesAgingRow[] = [...byCustomer.entries()]
    .map(([id, row]) => {
      const customer = customers.get(id);
      return {
        customer: { id, name: customer?.name ?? "", phone: customer?.phone ?? null },
        aging: row.aging,
        advance: row.advance,
        net: quantizeToCurrency(row.aging.total - row.advance, currency),
        sales: row.sales,
        openingDues: row.openingDues,
        oldestDay: row.oldestDay,
        oldestDueDay: row.oldestDueDay,
        hasEmail: Boolean(customer?.email),
      };
    })
    .sort((a, b) => b.net - a.net || a.customer.name.localeCompare(b.customer.name));
  const advance = quantizeToCurrency(rows.reduce((sum, row) => sum + row.advance, 0), currency);
  const aging = sumAging(rows.map((row) => row.aging), currency);
  return {
    currency,
    asOfDay,
    rows,
    totals: { aging, advance, net: quantizeToCurrency(aging.total - advance, currency) },
    scoped: viewer.scope.locationIds !== null,
  };
}
