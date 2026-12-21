import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { journals, saleReturnLines, supplierSchemeEntries } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { businessDay } from "../../dates/business-time";
import { businessTimeZone } from "../../hr/hr-time-server";
import { newId } from "../../ids";
import type { SaleRecord, SaleReturnRecord } from "../../sales/sale-record";
import { postSchemeSourcesAfterCommit, queueSchemePosting, schemeEntrySource } from "./scheme-postings";
import { lineAccrual, offerAmountOnLine, returnReversal, roundQty, voidReversal, type SchemeTerms } from "./scheme-rules";
import { schemesByPromotion } from "./schemes";

/**
 * BT W3 Wholesale (D-765): a supplier scheme on the sale's lifecycle, inside the sale's, the return's or the void's own
 * transaction (sales/sale-hooks.ts; registered by scheme-sale-hooks.ts):
 *
 * - **a sale**: each line a scheme's offer reached accrues what the supplier owes back (scheme-rules.ts `lineAccrual`):
 *   Gold Dealer buys 11 cartons, pays for 10; the free carton at cost, times the supplier's share, is owed. One accrual a
 *   line and scheme (`supplier_scheme_entries_accrual_key`): a replayed sale (its idempotency key) writes none again.
 * - **a return** of such a line takes back its part (cumulative over the line's returns, `returnReversal`), once a return
 *   line and scheme.
 * - **a void** takes back what the returns left, once a line and scheme.
 *
 * Each entry's journal is queued in the same transaction (inside a request), or posted after the commit (outside one).
 * A sale no scheme reached reads nothing more than its own lines.
 */

type EntryRow = typeof supplierSchemeEntries.$inferSelect;

const termsOf = (row: { kind: SchemeTerms["kind"]; buyQty: number | null; getQty: number | null; ratePercent: number | null; supplierSharePercent: number }): SchemeTerms => ({
  kind: row.kind,
  buyQty: row.buyQty,
  getQty: row.getQty,
  ratePercent: row.ratePercent,
  supplierSharePercent: row.supplierSharePercent,
});

function offerIdsOf(sale: Pick<SaleRecord, "lines">): string[] {
  const ids = new Set<string>();
  for (const line of sale.lines) {
    const discount = line.lineDiscount;
    if (!discount || !line.productId) continue;
    // BT port: Posify's line discount names one promotion (no `parts`).
    if (discount.source === "promotion" && discount.promotionId) ids.add(discount.promotionId);
  }
  return [...ids];
}

async function dayOf(at: Date): Promise<string> {
  return businessDay(at, await businessTimeZone());
}

/** Writes the sale's accruals in its transaction; the ids written (none when no scheme reached it, or on a replay). */
export async function accrueSaleSchemes(sale: SaleRecord, tx: Tx): Promise<string[]> {
  const offerIds = offerIdsOf(sale);
  if (offerIds.length === 0) return [];
  const schemes = await schemesByPromotion(offerIds, tx);
  if (schemes.size === 0) return [];
  const day = await dayOf(sale.soldAt ?? sale.createdAt);
  const rows: Array<typeof supplierSchemeEntries.$inferInsert> = [];
  for (const line of sale.lines) {
    if (!line.productId || !line.lineDiscount) continue;
    for (const [promotionId, scheme] of schemes) {
      const given = offerAmountOnLine(line.lineDiscount, promotionId);
      if (!(given > 0)) continue;
      const accrual = lineAccrual({ qty: line.qty, unitPrice: line.unitPrice, unitCost: line.unitCost ?? null }, given, termsOf(scheme), sale.currency);
      if (!(accrual.amount > 0)) continue;
      rows.push({
        _id: newId(),
        schemeId: scheme._id,
        supplierId: scheme.supplierId,
        kind: "accrual",
        saleId: sale._id,
        saleNumber: sale.number,
        saleLineId: line._id,
        productId: line.productId,
        locationId: sale.locationId,
        day,
        qty: roundQty(line.qty),
        freeQty: accrual.freeQty,
        givenValue: accrual.givenValue,
        costValue: accrual.costValue,
        amount: accrual.amount,
      });
    }
  }
  if (rows.length === 0) return [];
  const written = await tx.insert(supplierSchemeEntries).values(rows).onConflictDoNothing().returning({ id: supplierSchemeEntries._id });
  for (const row of written) await queueSchemePosting(tx, schemeEntrySource(row.id));
  return written.map((row) => row.id);
}

/** What the reversals of an accrual took so far (amounts as positive figures). */
function reversedOf(entries: readonly EntryRow[], accrual: EntryRow) {
  const mine = entries.filter((entry) => entry.kind === "reversal" && entry.saleLineId === accrual.saleLineId && entry.schemeId === accrual.schemeId);
  return {
    freeQty: roundQty(mine.reduce((sum, entry) => sum + entry.freeQty, 0)),
    givenValue: mine.reduce((sum, entry) => sum + entry.givenValue, 0),
    costValue: mine.reduce((sum, entry) => sum + entry.costValue, 0),
    amount: mine.reduce((sum, entry) => sum + Math.abs(entry.amount), 0),
  };
}

/** Writes a return's reversals in its transaction; the ids written. */
export async function reverseReturnSchemes(sale: SaleRecord, saleReturn: SaleReturnRecord, tx: Tx): Promise<string[]> {
  const lineIds = [...new Set(saleReturn.lines.map((line) => line.saleLineId).filter(Boolean))];
  if (lineIds.length === 0) return [];
  const entries = await tx.select().from(supplierSchemeEntries).where(and(eq(supplierSchemeEntries.saleId, sale._id), inArray(supplierSchemeEntries.saleLineId, lineIds)));
  const accruals = entries.filter((entry) => entry.kind === "accrual");
  if (accruals.length === 0) return [];
  // What earlier returns brought back of each line (this return's own lines left out).
  const earlier = await tx
    .select({ saleLineId: saleReturnLines.saleLineId, qty: sql<string>`sum(${saleReturnLines.qty})` })
    .from(saleReturnLines)
    .where(and(inArray(saleReturnLines.saleLineId, lineIds), ne(saleReturnLines.returnId, saleReturn._id)))
    .groupBy(saleReturnLines.saleLineId);
  const returnedBefore = new Map(earlier.map((row) => [row.saleLineId, Number(row.qty) || 0]));
  const day = await dayOf(saleReturn.createdAt);
  const rows: Array<typeof supplierSchemeEntries.$inferInsert> = [];
  for (const line of saleReturn.lines) {
    for (const accrual of accruals.filter((entry) => entry.saleLineId === line.saleLineId)) {
      const part = returnReversal(accrual, returnedBefore.get(line.saleLineId) ?? 0, line.qty, reversedOf(entries, accrual), saleReturn.currency);
      if (!(part.amount > 0)) continue;
      rows.push({
        _id: newId(),
        schemeId: accrual.schemeId,
        supplierId: accrual.supplierId,
        kind: "reversal",
        saleId: sale._id,
        saleNumber: sale.number,
        saleLineId: accrual.saleLineId,
        saleReturnId: saleReturn._id,
        saleReturnLineId: line._id,
        productId: accrual.productId,
        locationId: saleReturn.locationId,
        day,
        qty: roundQty(line.qty),
        freeQty: part.freeQty,
        givenValue: part.givenValue,
        costValue: part.costValue,
        amount: -part.amount,
      });
    }
  }
  if (rows.length === 0) return [];
  const written = await tx.insert(supplierSchemeEntries).values(rows).onConflictDoNothing().returning({ id: supplierSchemeEntries._id });
  for (const row of written) await queueSchemePosting(tx, schemeEntrySource(row.id));
  return written.map((row) => row.id);
}

/** Writes a void's reversals (what the returns left on each line) in its transaction; the ids written. */
export async function reverseVoidedSaleSchemes(sale: SaleRecord, tx: Tx, now: Date): Promise<string[]> {
  const entries = await tx.select().from(supplierSchemeEntries).where(eq(supplierSchemeEntries.saleId, sale._id));
  const accruals = entries.filter((entry) => entry.kind === "accrual");
  if (accruals.length === 0) return [];
  const day = await dayOf(now);
  const rows: Array<typeof supplierSchemeEntries.$inferInsert> = [];
  for (const accrual of accruals) {
    const left = voidReversal(accrual, reversedOf(entries, accrual), sale.currency);
    if (!(left.amount > 0)) continue;
    rows.push({
      _id: newId(),
      schemeId: accrual.schemeId,
      supplierId: accrual.supplierId,
      kind: "reversal",
      saleId: sale._id,
      saleNumber: sale.number,
      saleLineId: accrual.saleLineId,
      productId: accrual.productId,
      locationId: accrual.locationId,
      day,
      qty: accrual.qty,
      freeQty: left.freeQty,
      givenValue: left.givenValue,
      costValue: left.costValue,
      amount: -left.amount,
    });
  }
  if (rows.length === 0) return [];
  const written = await tx.insert(supplierSchemeEntries).values(rows).onConflictDoNothing().returning({ id: supplierSchemeEntries._id });
  for (const row of written) await queueSchemePosting(tx, schemeEntrySource(row.id));
  return written.map((row) => row.id);
}

/** After a sale, a return or a void committed: posts the sale's entries no journal exists for (outside a request). */
export async function postSaleSchemeEntries(saleId: string): Promise<void> {
  const rows = await getDb()
    .select({ id: supplierSchemeEntries._id })
    .from(supplierSchemeEntries)
    .where(and(eq(supplierSchemeEntries.saleId, saleId), sql`not exists (select 1 from ${journals} where ${journals.key} = 'supplier_scheme:entry:' || ${supplierSchemeEntries._id})`));
  await postSchemeSourcesAfterCommit(rows.map((row) => schemeEntrySource(row.id)));
}
