import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { coreDepositEvents, coreDeposits, journals } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import { postEventSafely } from "@/lib/accounting/post-events";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * BT P Auto Parts (D-777): what a core deposit's ledger rows post, registered as the `core_deposit` event by
 * accounting/post-events.ts. The document is one `core_deposit_events` row:
 *
 *   charge    Dr the tender's account          / Cr core deposits held (customer)
 *   refund    Dr core deposits held (customer)  / Cr the tender's account
 *   forfeit   Dr core deposits held (customer)  / Cr core deposits kept (other income)
 *
 * The deposit is never revenue: the sale's journal is the sale's alone. Each row posts once (key `core_deposit:<event>`).
 * The write that adds a row enqueues its post in the same transaction (`enqueueAccountingPost`); `postUnpostedCoreDepositEvents`
 * is the recovery: the daily auto parts run posts the rows with no `posted_at` and marks each once its journal exists.
 */

export const CORE_DEPOSIT_EVENT = "core_deposit";
export const coreDepositEventKey = (id: string) => journalKey(CORE_DEPOSIT_EVENT, id);

// BT port: Posify's chart has no core deposit accounts; the deposit held is a customer advance, a kept one other income.
const LIABILITY: AccountRef = { systemKey: "customer_advances" };
const KEPT: AccountRef = { systemKey: "other_income" };

export async function coreDepositEventPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id)
    ? await getDb()
        .select({ event: coreDepositEvents, saleNumber: coreDeposits.saleNumber, customerId: coreDeposits.customerId, itemName: coreDeposits.itemName })
        .from(coreDepositEvents)
        .innerJoin(coreDeposits, eq(coreDeposits._id, coreDepositEvents.depositId))
        .where(eq(coreDepositEvents._id, id))
        .limit(1)
    : [];
  if (!row) return { journals: [] };
  const amount = quantizeToCurrency(row.event.amount, ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.event.locationId;
  const method = (TENDER_KINDS as readonly string[]).includes(row.event.method ?? "") ? (row.event.method as TenderKind) : "cash";
  const party = row.customerId ? { partyType: "customer" as const, partyId: row.customerId } : {};
  let lines: JournalLineInput[];
  switch (row.event.kind) {
    case "charge":
      lines = [
        { account: ctx.accounts.tender(method, locationId), debit: amount, locationId },
        { account: LIABILITY, credit: amount, locationId, memo: `core deposit: ${row.itemName}`, ...party },
      ];
      break;
    case "refund":
      lines = [
        { account: LIABILITY, debit: amount, locationId, memo: `core returned: ${row.itemName}`, ...party },
        { account: ctx.accounts.tender(method, locationId), credit: amount, locationId },
      ];
      break;
    case "forfeit":
      lines = [
        { account: LIABILITY, debit: amount, locationId, memo: `core not returned: ${row.itemName}`, ...party },
        { account: KEPT, credit: amount, locationId },
      ];
      break;
    default:
      return { journals: [] };
  }
  return {
    journals: [
      {
        key: coreDepositEventKey(row.event._id),
        date: row.event.createdAt,
        source: { kind: CORE_DEPOSIT_EVENT as JournalSourceKind, id: row.event._id, ref: row.saleNumber },
        memo: `${row.saleNumber}: core deposit ${row.event.kind}`,
        locationId,
        lines,
      },
    ],
  };
}

/** Posts the rows no journal has been written for and marks each posted once its journal exists. Idempotent per row. */
export async function postUnpostedCoreDepositEvents(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: coreDepositEvents._id }).from(coreDepositEvents).where(isNull(coreDepositEvents.postedAt)).orderBy(asc(coreDepositEvents.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const [journal] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, coreDepositEventKey(row.id))).limit(1);
    if (!journal) await postEventSafely(CORE_DEPOSIT_EVENT, row.id);
    const [posted] = journal ? [journal] : await db.select({ id: journals._id }).from(journals).where(eq(journals.key, coreDepositEventKey(row.id))).limit(1);
    if (!posted) continue;
    await db.update(coreDepositEvents).set({ postedAt: now }).where(and(eq(coreDepositEvents._id, row.id), isNull(coreDepositEvents.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The ids of the unposted rows, for the reconcile's scan. */
export async function unpostedCoreDepositEventIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: coreDepositEvents._id })
    .from(coreDepositEvents)
    .where(and(isNull(coreDepositEvents.postedAt), after ? gt(coreDepositEvents._id, after) : undefined))
    .orderBy(asc(coreDepositEvents._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
