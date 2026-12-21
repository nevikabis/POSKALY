import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { journals, laundryRiderCash } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { journalKey, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "../../accounting/post-events";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";

/**
 * BT Wave 3 Lane L3 (D-787): a rider's cash on the books (rider-cash.ts writes the rows). A `collected` row posts Dr cash in
 * transit / Cr the branch's cash after its commit (the receipt booked the cash at the branch; the rider holds it); the
 * hand-in's drawer `in` event (Dr the branch's cash / Cr cash in transit) nets it. Registered in accounting/post-events.ts
 * (`laundry_rider_cash`, a literal there as the hotel's) and in the reconcile's sources; `postUnpostedRiderCash` is the recovery.
 */

export const RIDER_CASH_EVENT = "laundry_rider_cash";
export const riderCashKey = (id: string) => journalKey(RIDER_CASH_EVENT, id);

/** A collected row's journal: Dr cash in transit / Cr the branch's cash. A hand-in posts nothing here (its drawer event does). */
export async function riderCashPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(laundryRiderCash).where(eq(laundryRiderCash._id, id)).limit(1) : [];
  if (!row || row.kind !== "collected") return { journals: [] };
  const amount = quantizeToCurrency(Number(row.amount), ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.locationId;
  const memo = "Cash on delivery held by the rider";
  const lines: JournalLineInput[] = [
    { account: { systemKey: "cash_in_transit" }, debit: amount, locationId, memo },
    { account: ctx.accounts.cash(locationId), credit: amount, locationId, memo },
  ];
  return { journals: [{ key: riderCashKey(row._id), date: row.at, source: { kind: RIDER_CASH_EVENT as JournalSourceKind, id: row._id, ref: null }, memo, locationId, lines }] };
}

/** The recovery: posts collected rows with no journal yet and marks each posted once it exists. Idempotent per row. */
export async function postUnpostedRiderCash(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: laundryRiderCash._id }).from(laundryRiderCash).where(isNull(laundryRiderCash.postedAt)).orderBy(asc(laundryRiderCash.at)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const find = () => db.select({ id: journals._id }).from(journals).where(eq(journals.key, riderCashKey(row.id))).limit(1);
    let [journal] = await find();
    if (!journal) {
      await postEventSafely(RIDER_CASH_EVENT, row.id);
      [journal] = await find();
    }
    if (!journal) continue;
    await db.update(laundryRiderCash).set({ postedAt: now }).where(and(eq(laundryRiderCash._id, row.id), isNull(laundryRiderCash.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The unposted rows' ids, for the reconcile's scan. */
export async function unpostedRiderCashIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: laundryRiderCash._id })
    .from(laundryRiderCash)
    .where(and(isNull(laundryRiderCash.postedAt), after ? gt(laundryRiderCash._id, after) : undefined))
    .orderBy(asc(laundryRiderCash._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
