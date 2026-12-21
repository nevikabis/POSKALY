import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { assetMaintenanceCosts, assetMaintenanceTickets, fixedAssets, journals } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { journalKey, type AccountRef, type JournalLineInput } from "../accounting/journal-lines";
import { postEventSafely } from "../accounting/post-events";
import type { JournalDraft, PostingContext } from "../accounting/postings";
import { isValidId } from "../ids";
import { quantizeToCurrency } from "../intl/money";

/**
 * BT Wave 1 Lane S (D-778): what an asset maintenance cost row posts, registered as the `asset_maintenance` event by
 * accounting/post-events.ts. The document is one `asset_maintenance_costs` row:
 *
 *   cost      Dr repairs and maintenance (expense)        / Cr the branch's cash, the bank, or accounts payable
 *   reversal  Dr the branch's cash, the bank, or payable   / Cr repairs and maintenance (a reopened ticket)
 *
 * Each row posts once (key `asset_maintenance:<row>`). The close (or reopen) that writes the row enqueues its post in the same
 * transaction (`enqueueAccountingPost`), so the journal is written after the commit by the job, never inline;
 * `postUnpostedMaintenanceCosts` is the recovery (the reconcile scans the rows with no `posted_at`).
 */

export const ASSET_MAINTENANCE_EVENT = "asset_maintenance";
export const maintenanceCostKey = (id: string) => journalKey(ASSET_MAINTENANCE_EVENT, id);

const EXPENSE: AccountRef = { systemKey: "repairs_maintenance" };
const PAYABLE: AccountRef = { systemKey: "accounts_payable" };

export async function maintenanceCostPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id)
    ? await getDb()
        .select({ cost: assetMaintenanceCosts, ticketNumber: assetMaintenanceTickets.number, assetName: fixedAssets.name })
        .from(assetMaintenanceCosts)
        .innerJoin(assetMaintenanceTickets, eq(assetMaintenanceTickets._id, assetMaintenanceCosts.ticketId))
        .innerJoin(fixedAssets, eq(fixedAssets._id, assetMaintenanceCosts.assetId))
        .where(eq(assetMaintenanceCosts._id, id))
        .limit(1)
    : [];
  if (!row) return { journals: [] };
  const amount = quantizeToCurrency(Number(row.cost.amount), ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.cost.locationId ?? null;
  const money: AccountRef = row.cost.paidWith === "cash" ? ctx.accounts.cash(locationId) : row.cost.paidWith === "bank" ? ctx.accounts.bank() : PAYABLE;
  const memo = `${row.ticketNumber}: ${row.assetName}${row.cost.vendorName ? ` (${row.cost.vendorName})` : ""}`;
  const lines: JournalLineInput[] =
    row.cost.kind === "cost"
      ? [
          { account: EXPENSE, debit: amount, locationId, memo },
          { account: money, credit: amount, locationId },
        ]
      : [
          { account: money, debit: amount, locationId },
          { account: EXPENSE, credit: amount, locationId, memo: `${memo}: reopened` },
        ];
  return {
    journals: [
      {
        key: maintenanceCostKey(String(row.cost._id)),
        date: row.cost.createdAt,
        source: { kind: ASSET_MAINTENANCE_EVENT as JournalSourceKind, id: String(row.cost._id), ref: row.ticketNumber },
        memo: `${row.ticketNumber}: maintenance ${row.cost.kind === "cost" ? "cost" : "cost taken back"}`,
        locationId,
        lines,
      },
    ],
  };
}

/** Posts the rows no journal has been written for and marks each posted once its journal exists. Idempotent per row. */
export async function postUnpostedMaintenanceCosts(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db.select({ id: assetMaintenanceCosts._id }).from(assetMaintenanceCosts).where(isNull(assetMaintenanceCosts.postedAt)).orderBy(asc(assetMaintenanceCosts.createdAt)).limit(limit);
  let marked = 0;
  for (const row of rows) {
    const key = maintenanceCostKey(String(row.id));
    const [journal] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, key)).limit(1);
    if (!journal) await postEventSafely(ASSET_MAINTENANCE_EVENT, row.id);
    const [posted] = journal ? [journal] : await db.select({ id: journals._id }).from(journals).where(eq(journals.key, key)).limit(1);
    if (!posted) continue;
    await db.update(assetMaintenanceCosts).set({ postedAt: now }).where(and(eq(assetMaintenanceCosts._id, row.id), isNull(assetMaintenanceCosts.postedAt)));
    marked += 1;
  }
  return marked;
}

/** The ids of the unposted rows, for the reconcile's scan. */
export async function unpostedMaintenanceCostIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: assetMaintenanceCosts._id })
    .from(assetMaintenanceCosts)
    .where(and(isNull(assetMaintenanceCosts.postedAt), after ? gt(assetMaintenanceCosts._id, after) : undefined))
    .orderBy(asc(assetMaintenanceCosts._id))
    .limit(limit);
  return rows.map((row) => String(row.id));
}
