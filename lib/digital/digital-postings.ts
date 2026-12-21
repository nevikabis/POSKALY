import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { digitalReplacements, digitalSupplierClaimRecoveries, digitalSupplierClaims, journals, suppliers } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { journalKey, type AccountRef } from "../accounting/journal-lines";
import { postEventSafely } from "../accounting/post-events";
import type { JournalDraft, PostingContext } from "../accounting/postings";
import { isValidId } from "../ids";
import { quantizeToCurrency } from "../intl/money";

/**
 * BT T5 Digital Goods (D-762): what a replacement and a supplier's money back post, registered by accounting/post-events.ts:
 *
 *   digital_replacement      Dr cost of goods / Cr inventory      the replacement code's cost (a code of unknown cost books nothing)
 *   digital_claim_recovery   Dr the cash or bank account / Cr cost of goods     money the supplier paid back on a claim
 *
 * The defective code's own cost stays where the sale booked it; a replacement code the supplier sent back came in at no cost, so
 * selling it later books none. Each row posts once (key `<event>:<id>`), queued in the row's own transaction
 * (`enqueueAccountingPost`); `postUnpostedDigitalRows` is the recovery (the digital sweep) and marks `posted_at` once the journal
 * exists, and the reconcile reads the unmarked rows.
 */

export const DIGITAL_REPLACEMENT_EVENT = "digital_replacement";
export const DIGITAL_CLAIM_RECOVERY_EVENT = "digital_claim_recovery";

const COGS: AccountRef = { systemKey: "cost_of_goods" };
const INVENTORY: AccountRef = { systemKey: "inventory" };

export async function digitalReplacementPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id) ? await getDb().select().from(digitalReplacements).where(eq(digitalReplacements._id, id)).limit(1) : [];
  if (!row || row.unitCost === null || !row.locationId) return { journals: [] };
  const amount = quantizeToCurrency(Number(row.unitCost), ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  return {
    journals: [
      {
        key: journalKey(DIGITAL_REPLACEMENT_EVENT, row._id),
        date: row.createdAt,
        source: { kind: DIGITAL_REPLACEMENT_EVENT as JournalSourceKind, id: row._id, ref: row.saleId },
        memo: `Replacement code: ${row.reason}`.slice(0, 300),
        locationId: row.locationId,
        lines: [
          { account: COGS, debit: amount, locationId: row.locationId, memo: "replacement code" },
          { account: INVENTORY, credit: amount, locationId: row.locationId },
        ],
      },
    ],
  };
}

export async function digitalClaimRecoveryPlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [row] = isValidId(id)
    ? await getDb()
        .select({ recovery: digitalSupplierClaimRecoveries, supplierId: digitalSupplierClaims.supplierId, supplierName: suppliers.name })
        .from(digitalSupplierClaimRecoveries)
        .innerJoin(digitalSupplierClaims, eq(digitalSupplierClaims._id, digitalSupplierClaimRecoveries.claimId))
        .leftJoin(suppliers, eq(suppliers._id, digitalSupplierClaims.supplierId))
        .where(eq(digitalSupplierClaimRecoveries._id, id))
        .limit(1)
    : [];
  if (!row || row.recovery.kind !== "money" || !row.recovery.accountId || !row.recovery.locationId) return { journals: [] };
  const amount = quantizeToCurrency(Number(row.recovery.amount), ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const locationId = row.recovery.locationId;
  return {
    journals: [
      {
        key: journalKey(DIGITAL_CLAIM_RECOVERY_EVENT, row.recovery._id),
        date: row.recovery.receivedAt,
        source: { kind: DIGITAL_CLAIM_RECOVERY_EVENT as JournalSourceKind, id: row.recovery._id, ref: row.recovery.claimId },
        memo: `Claim on ${row.supplierName ?? "supplier"}: money back for defective codes`.slice(0, 300),
        locationId,
        lines: [
          { account: { accountId: row.recovery.accountId }, debit: amount, locationId: row.recovery.accountLocationId ?? locationId, memo: row.recovery.method ?? "claim recovery", partyType: "supplier", partyId: row.supplierId },
          { account: COGS, credit: amount, locationId, memo: "supplier claim recovered" },
        ],
      },
    ],
  };
}

/** The recovery: posts the rows no journal has been written for and marks each once its journal exists. Idempotent per row. */
export async function postUnpostedDigitalRows(limit = 200, now: Date = new Date()): Promise<number> {
  const db = getDb();
  let marked = 0;
  const replacements = await db.select({ id: digitalReplacements._id }).from(digitalReplacements).where(isNull(digitalReplacements.postedAt)).orderBy(asc(digitalReplacements._id)).limit(limit);
  for (const row of replacements) {
    if (await postAndFind(DIGITAL_REPLACEMENT_EVENT, row.id)) {
      await db.update(digitalReplacements).set({ postedAt: now }).where(and(eq(digitalReplacements._id, row.id), isNull(digitalReplacements.postedAt)));
      marked += 1;
    } else {
      // A replacement code of unknown cost posts nothing: it is marked all the same (nothing will ever post).
      const [own] = await db.select({ unitCost: digitalReplacements.unitCost }).from(digitalReplacements).where(eq(digitalReplacements._id, row.id)).limit(1);
      if (own && (own.unitCost === null || Number(own.unitCost) === 0)) {
        await db.update(digitalReplacements).set({ postedAt: now }).where(and(eq(digitalReplacements._id, row.id), isNull(digitalReplacements.postedAt)));
        marked += 1;
      }
    }
  }
  const recoveries = await db
    .select({ id: digitalSupplierClaimRecoveries._id, kind: digitalSupplierClaimRecoveries.kind })
    .from(digitalSupplierClaimRecoveries)
    .where(isNull(digitalSupplierClaimRecoveries.postedAt))
    .orderBy(asc(digitalSupplierClaimRecoveries._id))
    .limit(limit);
  for (const row of recoveries) {
    // Codes sent back post nothing (they came in at no cost): marked at once.
    if (row.kind === "codes" || (await postAndFind(DIGITAL_CLAIM_RECOVERY_EVENT, row.id))) {
      await db.update(digitalSupplierClaimRecoveries).set({ postedAt: now }).where(and(eq(digitalSupplierClaimRecoveries._id, row.id), isNull(digitalSupplierClaimRecoveries.postedAt)));
      marked += 1;
    }
  }
  return marked;
}

async function postAndFind(event: string, id: string): Promise<boolean> {
  const db = getDb();
  const key = journalKey(event, id);
  const [journal] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, key)).limit(1);
  if (journal) return true;
  await postEventSafely(event, id);
  const [posted] = await db.select({ id: journals._id }).from(journals).where(eq(journals.key, key)).limit(1);
  return Boolean(posted);
}

/** The reconcile's scans: the rows not yet marked posted that should post (a costed replacement, money back). */
export async function unpostedReplacementIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: digitalReplacements._id })
    .from(digitalReplacements)
    .where(and(isNull(digitalReplacements.postedAt), gt(digitalReplacements.unitCost, 0), after ? gt(digitalReplacements._id, after) : undefined))
    .orderBy(asc(digitalReplacements._id))
    .limit(limit);
  return rows.map((row) => row.id);
}

export async function unpostedClaimRecoveryIds(after: string | null, limit: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: digitalSupplierClaimRecoveries._id })
    .from(digitalSupplierClaimRecoveries)
    .where(and(isNull(digitalSupplierClaimRecoveries.postedAt), eq(digitalSupplierClaimRecoveries.kind, "money"), after ? gt(digitalSupplierClaimRecoveries._id, after) : undefined))
    .orderBy(asc(digitalSupplierClaimRecoveries._id))
    .limit(limit);
  return rows.map((row) => row.id);
}
