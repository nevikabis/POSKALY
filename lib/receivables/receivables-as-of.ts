import "server-only";

import { and, asc, eq, gt, gte, inArray, isNotNull, lt, lte, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  customerAdvanceRefunds,
  customerReceiptAllocations,
  customerReceipts,
  customerWriteOffLines,
  customerWriteOffs,
  openingDues,
  saleReturnBalanceRefunds,
  saleReturns,
  saleTenders,
  sales,
} from "@/lib/pg/schema";

/**
 * R7 (G8): what customers owed at the end of a past day, rebuilt from the
 * documents' own dated history — never from today's `due` caches — so the
 * aging of 30 September reads as it stood on 30 September:
 *
 * - a sale owed its total, less what the till took when it was rung up, the
 *   balances paid at a till before then, the receipts applied to it before
 *   then (unless the receipt was reversed before then), and what returns
 *   made before then took off its due; a sale voided before then owed
 *   nothing;
 * - an opening due owed its amount less the receipts applied to it before
 *   then; one reversed before then owed nothing;
 * - an advance is a receipt taken before then (not reversed before then),
 *   less what it had been applied to by then and what of it was paid back
 *   by then (a refund not undone by then, Money review gap 2);
 * - a sale or an opening due also owed less what was written off it before
 *   then (unless the write-off was undone before then, Money review gap 1).
 *
 * A document whose due is 0 today and that has not changed since `end` owed
 * nothing then either, so only the open ones and the ones touched since are
 * read (`updated_at`).
 */

export interface ReceivablesSnapshot {
  sales: Array<{ _id: string; customerId: string; soldAt: Date; due: number }>;
  openings: Array<{ _id: string; partyId: string; day: string; dueDay: string; due: number }>;
  advances: Array<{ _id: string; total: number }>;
}

/** A branch condition on a table's branch column (`branchCondition` for the viewer); undefined: every branch. */
export type BranchOf = (column: AnyColumn) => SQL | undefined;

type ReceiptState = { status: string; reversedAt: Date | null; allocations: Array<{ saleId: string | null; openingDueId: string | null; amount: number; at: Date }> };
type WriteOffState = { status: string; reversedAt: Date | null; writtenOffAt: Date; lines: Array<{ saleId: string | null; openingDueId: string | null; amount: number }> };

/** What a receipt had paid on each sale or opening due by `end`, by its id. */
function receiptPayments(receipts: readonly ReceiptState[], end: Date, field: "saleId" | "openingDueId") {
  const paid = new Map<string, number>();
  for (const receipt of receipts) {
    if (receipt.status === "reversed" && receipt.reversedAt && receipt.reversedAt < end) continue;
    for (const allocation of receipt.allocations) {
      const id = allocation[field];
      if (!id || !(allocation.at < end)) continue;
      paid.set(String(id), (paid.get(String(id)) ?? 0) + allocation.amount);
    }
  }
  return paid;
}

/** Money review gap 1: what write-offs had taken off each sale or opening due by `end`, by its id. */
function writtenOff(writeOffs: readonly WriteOffState[], end: Date, field: "saleId" | "openingDueId") {
  const off = new Map<string, number>();
  for (const writeOff of writeOffs) {
    if (!(writeOff.writtenOffAt < end)) continue;
    if (writeOff.status === "reversed" && writeOff.reversedAt && writeOff.reversedAt < end) continue;
    for (const line of writeOff.lines) {
      const id = line[field];
      if (id) off.set(String(id), (off.get(String(id)) ?? 0) + line.amount);
    }
  }
  return off;
}

/** Rows grouped under their parent's id, in the order read. */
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

export async function receivablesAsOf(params: {
  /** The branch filter on each table's branch column. */
  branchOf: BranchOf;
  customerId: string | null;
  /** The first instant after the day read. */
  end: Date;
  /** That day, as a business day. */
  asOfDay: string;
  currency: string;
}): Promise<ReceivablesSnapshot> {
  const { branchOf, customerId, end, asOfDay, currency } = params;
  const db = getDb();
  const saleCandidate = and(
    branchOf(sales.locationId),
    customerId ? eq(sales.customerId, customerId) : isNotNull(sales.customerId),
    lt(sales.soldAt, end),
    or(gt(sales.due, 0), gte(sales.updatedAt, end)),
  );
  const openingCandidate = and(
    branchOf(openingDues.locationId),
    eq(openingDues.partyType, "customer"),
    customerId ? eq(openingDues.partyId, customerId) : undefined,
    lte(openingDues.day, asOfDay),
    or(eq(openingDues.status, "posted"), and(eq(openingDues.status, "reversed"), gte(openingDues.reversedAt, end))),
  );
  // The sale ids and opening due ids read, as subqueries: their payments, returns and write-offs are read by them.
  const candidateSaleIds = db.select({ id: sales._id }).from(sales).where(saleCandidate);
  const candidateOpeningIds = db.select({ id: openingDues._id }).from(openingDues).where(openingCandidate);

  const [candidates, tenders, openingCandidates, advances] = await Promise.all([
    db
      .select({ _id: sales._id, customerId: sales.customerId, soldAt: sales.soldAt, total: sales.total, status: sales.status, voidedAt: sales.voidedAt })
      .from(sales)
      .where(saleCandidate)
      .orderBy(asc(sql`${sales._id} collate "C"`)),
    db
      .select({ saleId: saleTenders.saleId, kind: saleTenders.kind, amount: saleTenders.amount, collectedAt: saleTenders.collectedAt })
      .from(saleTenders)
      .where(inArray(saleTenders.saleId, candidateSaleIds))
      .orderBy(asc(saleTenders.saleId), asc(saleTenders.position)),
    db
      .select({ _id: openingDues._id, partyId: openingDues.partyId, day: openingDues.day, dueDay: openingDues.dueDay, amount: openingDues.amount })
      .from(openingDues)
      .where(openingCandidate),
    db.execute<{ customer_id: string; total: string }>(sql`
      select customer_id, sum(left_amount) as total from (
        select ${customerReceipts.customerId} as customer_id,
          ${customerReceipts.amount}
            - coalesce((select sum(${customerReceiptAllocations.amount}) from ${customerReceiptAllocations}
                where ${customerReceiptAllocations.receiptId} = ${customerReceipts._id} and ${customerReceiptAllocations.at} < ${end}), 0)
            -- Money review gap 2: paid back by then, and not undone by then.
            - coalesce((select sum(${customerAdvanceRefunds.amount}) from ${customerAdvanceRefunds}
                where ${customerAdvanceRefunds.receiptId} = ${customerReceipts._id} and ${customerAdvanceRefunds.at} < ${end}
                  and (${customerAdvanceRefunds.reversedAt} is null or ${customerAdvanceRefunds.reversedAt} >= ${end})), 0) as left_amount
        from ${customerReceipts}
        where ${and(
          branchOf(customerReceipts.locationId),
          customerId ? eq(customerReceipts.customerId, customerId) : undefined,
          lt(customerReceipts.receivedAt, end),
          or(eq(customerReceipts.status, "posted"), and(eq(customerReceipts.status, "reversed"), gte(customerReceipts.reversedAt, end))),
        )}
      ) receipts_left
      where left_amount > 0.000001
      group by customer_id`),
  ]);

  const live = candidates.filter((sale) => !(sale.status === "voided" && (!sale.voidedAt || sale.voidedAt < end)));
  const [allocationRows, returns, writeOffLineRows] = await Promise.all([
    live.length || openingCandidates.length
      ? db
          .select({
            receiptId: customerReceiptAllocations.receiptId,
            saleId: customerReceiptAllocations.saleId,
            openingDueId: customerReceiptAllocations.openingDueId,
            amount: customerReceiptAllocations.amount,
            at: customerReceiptAllocations.at,
            status: customerReceipts.status,
            reversedAt: customerReceipts.reversedAt,
          })
          .from(customerReceiptAllocations)
          .innerJoin(customerReceipts, eq(customerReceipts._id, customerReceiptAllocations.receiptId))
          .where(or(inArray(customerReceiptAllocations.saleId, candidateSaleIds), inArray(customerReceiptAllocations.openingDueId, candidateOpeningIds)))
          .orderBy(asc(sql`${customerReceiptAllocations.receiptId} collate "C"`), asc(customerReceiptAllocations.position))
      : Promise.resolve([]),
    live.length
      ? db
          .select({
            saleId: saleReturns.saleId,
            total: saleReturns.total,
            refundAmount: saleReturns.refundAmount,
            balances: sql<string>`coalesce((select sum(${saleReturnBalanceRefunds.amount}) from ${saleReturnBalanceRefunds} where ${saleReturnBalanceRefunds.returnId} = ${saleReturns._id}), 0)`,
          })
          .from(saleReturns)
          .where(and(inArray(saleReturns.saleId, candidateSaleIds), lt(saleReturns.returnedAt, end)))
      : Promise.resolve([]),
    live.length || openingCandidates.length
      ? db
          .select({
            writeOffId: customerWriteOffLines.writeOffId,
            saleId: customerWriteOffLines.saleId,
            openingDueId: customerWriteOffLines.openingDueId,
            amount: customerWriteOffLines.amount,
            status: customerWriteOffs.status,
            reversedAt: customerWriteOffs.reversedAt,
            writtenOffAt: customerWriteOffs.writtenOffAt,
          })
          .from(customerWriteOffLines)
          .innerJoin(customerWriteOffs, eq(customerWriteOffs._id, customerWriteOffLines.writeOffId))
          .where(
            and(
              lt(customerWriteOffs.writtenOffAt, end),
              or(inArray(customerWriteOffLines.saleId, candidateSaleIds), inArray(customerWriteOffLines.openingDueId, candidateOpeningIds)),
            ),
          )
          .orderBy(asc(sql`${customerWriteOffLines.writeOffId} collate "C"`), asc(customerWriteOffLines.position))
      : Promise.resolve([]),
  ]);
  const receipts: ReceiptState[] = [...grouped(allocationRows, (row) => row.receiptId).values()].map((rows) => ({
    status: rows[0]!.status,
    reversedAt: rows[0]!.reversedAt ?? null,
    allocations: rows.map((row) => ({ saleId: row.saleId ?? null, openingDueId: row.openingDueId ?? null, amount: Number(row.amount), at: row.at })),
  }));
  const writeOffs: WriteOffState[] = [...grouped(writeOffLineRows, (row) => row.writeOffId).values()].map((rows) => ({
    status: rows[0]!.status,
    reversedAt: rows[0]!.reversedAt ?? null,
    writtenOffAt: rows[0]!.writtenOffAt,
    lines: rows.map((row) => ({ saleId: row.saleId ?? null, openingDueId: row.openingDueId ?? null, amount: Number(row.amount) })),
  }));
  const paidBySale = receiptPayments(receipts, end, "saleId");
  const paidByOpening = receiptPayments(receipts, end, "openingDueId");
  const offBySale = writtenOff(writeOffs, end, "saleId");
  const offByOpening = writtenOff(writeOffs, end, "openingDueId");
  // A return takes the due off before any money goes out: what it did not pay back or put on balances.
  const returnedOffDue = new Map<string, number>();
  for (const back of returns) {
    const out = Number(back.refundAmount) + Number(back.balances);
    const offDue = Math.max(0, Number(back.total) - out);
    returnedOffDue.set(back.saleId, (returnedOffDue.get(back.saleId) ?? 0) + offDue);
  }
  const tendersOf = grouped(tenders, (tender) => tender.saleId);

  const owedSales = live
    .map((sale) => {
      const tendered = (tendersOf.get(sale._id) ?? []).reduce(
        (sum, tender) => sum + (tender.kind === "balance" && !(tender.collectedAt < end) ? 0 : Number(tender.amount)),
        0,
      );
      const owed = Number(sale.total) - tendered - (paidBySale.get(sale._id) ?? 0) - (returnedOffDue.get(sale._id) ?? 0) - (offBySale.get(sale._id) ?? 0);
      return { _id: sale._id, customerId: sale.customerId!, soldAt: sale.soldAt, due: quantizeToCurrency(Math.max(0, owed), currency) };
    })
    .filter((sale) => sale.due > 0);
  const openings = openingCandidates
    .map((opening) => ({
      _id: opening._id,
      partyId: opening.partyId,
      day: opening.day,
      dueDay: opening.dueDay,
      due: quantizeToCurrency(Math.max(0, Number(opening.amount) - (paidByOpening.get(opening._id) ?? 0) - (offByOpening.get(opening._id) ?? 0)), currency),
    }))
    .filter((opening) => opening.due > 0);
  return {
    sales: owedSales,
    openings,
    advances: advances.rows.map((row) => ({ _id: row.customer_id, total: quantizeToCurrency(Number(row.total), currency) })),
  };
}
