import { and, asc, eq, gt, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { journals, supplierSchemeClaims, supplierSchemeEntries, supplierSchemeSettlements } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { journalKey, type AccountRef, type JournalLineInput } from "../../accounting/journal-lines";
import { postEventSafely } from "../../accounting/post-events";
import { postingsQueued, queuePosting } from "@/lib/port-shims/posting-queue";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";

/**
 * BT W3 Wholesale (D-765): what a supplier scheme posts, registered as the `supplier_scheme` event by
 * accounting/post-events.ts. The source is one row, named `entry:<id>` or `settlement:<id>`:
 *
 *   accrual      Dr supplier scheme receivable (supplier) / Cr supplier scheme income
 *   reversal     Dr supplier scheme income                 / Cr supplier scheme receivable (supplier)
 *   money back   Dr the cash or bank account               / Cr supplier scheme receivable (supplier)
 *   goods back   Dr inventory adjustments                  / Cr supplier scheme receivable (supplier)
 *                (the stock adjustment that brought the goods in posts Dr inventory / Cr inventory adjustments itself)
 *
 * The free units' cost is the sale's cost of goods sold as before: the supplier's part comes back as income. Each row
 * posts once (key `supplier_scheme:<entry|settlement>:<id>`). The write that adds a row queues its post in the same
 * transaction inside a request (`queuePosting`), or posts it right after the commit elsewhere; the reconcile scans the
 * rows with no journal (`unpostedSchemeSources`), so a lost post is found and made again.
 */

export const SUPPLIER_SCHEME_EVENT = "supplier_scheme";
export const schemeEntrySource = (id: string) => `entry:${id}`;
export const schemeSettlementSource = (id: string) => `settlement:${id}`;
export const schemeJournalKey = (source: string) => journalKey(SUPPLIER_SCHEME_EVENT, source);

const RECEIVABLE: AccountRef = { systemKey: "supplier_scheme_receivable" };
const INCOME: AccountRef = { systemKey: "supplier_scheme_income" };
const ADJUSTMENTS: AccountRef = { systemKey: "inventory_adjustment" };

function parseSource(source: string): { kind: "entry" | "settlement"; id: string } | null {
  const [kind, id] = String(source ?? "").split(":");
  if ((kind !== "entry" && kind !== "settlement") || !isValidId(id)) return null;
  return { kind, id: id.toLowerCase() };
}

export async function supplierSchemePlan(source: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const parsed = parseSource(source);
  if (!parsed) return { journals: [] };
  const db = getDb();
  if (parsed.kind === "entry") {
    const [entry] = await db.select().from(supplierSchemeEntries).where(eq(supplierSchemeEntries._id, parsed.id)).limit(1);
    if (!entry) return { journals: [] };
    const amount = quantizeToCurrency(Math.abs(entry.amount), ctx.currency);
    if (!(amount > 0)) return { journals: [] };
    const party = { partyType: "supplier" as const, partyId: entry.supplierId };
    const locationId = entry.locationId;
    const memo = entry.kind === "accrual" ? `scheme given on ${entry.saleNumber}` : `scheme taken back on ${entry.saleNumber}`;
    const lines: JournalLineInput[] =
      entry.kind === "accrual"
        ? [
            { account: RECEIVABLE, debit: amount, locationId, memo, ...party },
            { account: INCOME, credit: amount, locationId },
          ]
        : [
            { account: INCOME, debit: amount, locationId },
            { account: RECEIVABLE, credit: amount, locationId, memo, ...party },
          ];
    return {
      journals: [
        {
          key: schemeJournalKey(source),
          date: entry.createdAt,
          source: { kind: SUPPLIER_SCHEME_EVENT, id: entry._id, ref: entry.saleNumber },
          memo: `${entry.saleNumber}: supplier scheme ${entry.kind}`,
          locationId,
          lines,
        },
      ],
    };
  }
  const [row] = await db
    .select({ settlement: supplierSchemeSettlements, claimNumber: supplierSchemeClaims.number })
    .from(supplierSchemeSettlements)
    .innerJoin(supplierSchemeClaims, eq(supplierSchemeClaims._id, supplierSchemeSettlements.claimId))
    .where(eq(supplierSchemeSettlements._id, parsed.id))
    .limit(1);
  if (!row) return { journals: [] };
  const settlement = row.settlement;
  const amount = quantizeToCurrency(settlement.amount, ctx.currency);
  if (!(amount > 0)) return { journals: [] };
  const party = { partyType: "supplier" as const, partyId: settlement.supplierId };
  const locationId = settlement.locationId ?? settlement.accountLocationId ?? null;
  const debit: JournalLineInput =
    settlement.kind === "money"
      ? { account: { accountId: settlement.accountId! }, debit: amount, locationId: settlement.accountLocationId ?? locationId, ...(settlement.method ? { memo: settlement.method } : {}) }
      : { account: ADJUSTMENTS, debit: amount, locationId, memo: `scheme goods on ${row.claimNumber}` };
  return {
    journals: [
      {
        key: schemeJournalKey(source),
        date: settlement.at,
        source: { kind: SUPPLIER_SCHEME_EVENT, id: settlement._id, ref: row.claimNumber },
        memo: `${row.claimNumber}: supplier scheme recovered (${settlement.kind})`,
        locationId,
        lines: [debit, { account: RECEIVABLE, credit: amount, locationId, memo: `recovered on ${row.claimNumber}`, ...party }],
      },
    ],
  };
}

/** Queues a row's post in its own transaction (inside a request). */
export async function queueSchemePosting(tx: Tx, source: string): Promise<void> {
  await queuePosting(tx, SUPPLIER_SCHEME_EVENT, source);
}

/** After the commit, outside a request: posts in place (inside one, the queued job does). */
export async function postSchemeSourcesAfterCommit(sources: readonly string[]): Promise<void> {
  if (postingsQueued()) return;
  for (const source of sources) await postEventSafely(SUPPLIER_SCHEME_EVENT, source);
}

/** Whether a row's journal exists. */
export async function schemeSourcePosted(source: string): Promise<boolean> {
  const [row] = await getDb().select({ id: journals._id }).from(journals).where(eq(journals.key, schemeJournalKey(source))).limit(1);
  return Boolean(row);
}

/**
 * The rows no journal exists for yet, for the reconcile's scan (entries first, then settlements, each in id order). The
 * cursor is the last source returned.
 */
export async function unpostedSchemeSources(after: string | null, limit: number): Promise<string[]> {
  const db = getDb();
  const cursor = after ? parseSource(after) : null;
  const out: string[] = [];
  if (!cursor || cursor.kind === "entry") {
    const entries = await db
      .select({ id: supplierSchemeEntries._id })
      .from(supplierSchemeEntries)
      .where(
        and(
          cursor ? gt(supplierSchemeEntries._id, cursor.id) : undefined,
          sql`not exists (select 1 from ${journals} where ${journals.key} = 'supplier_scheme:entry:' || ${supplierSchemeEntries._id})`,
        ),
      )
      .orderBy(asc(supplierSchemeEntries._id))
      .limit(limit);
    out.push(...entries.map((row) => schemeEntrySource(row.id)));
  }
  if (out.length < limit) {
    const settlements = await db
      .select({ id: supplierSchemeSettlements._id })
      .from(supplierSchemeSettlements)
      .where(
        and(
          cursor?.kind === "settlement" ? gt(supplierSchemeSettlements._id, cursor.id) : undefined,
          sql`not exists (select 1 from ${journals} where ${journals.key} = 'supplier_scheme:settlement:' || ${supplierSchemeSettlements._id})`,
        ),
      )
      .orderBy(asc(supplierSchemeSettlements._id))
      .limit(limit - out.length);
    out.push(...settlements.map((row) => schemeSettlementSource(row.id)));
  }
  return out;
}

/** Posts every row with no journal yet (a sweep, a test). Idempotent per row: the journal key holds it. */
export async function postUnpostedSchemeSources(limit = 500): Promise<number> {
  const sources = await unpostedSchemeSources(null, limit);
  for (const source of sources) await postEventSafely(SUPPLIER_SCHEME_EVENT, source);
  return sources.length;
}
