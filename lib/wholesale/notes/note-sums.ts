import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { wholesaleNotes } from "@/lib/pg/schema";

/**
 * BT W2 Wholesale (D-764): what supplier notes took off suppliers' payables (debit notes the business issued, credit notes
 * the suppliers gave), not voided. The payable's truth subtracts it (purchasing/supplier-ledger.ts
 * `supplierPayableFromDocuments`, accounting/balance-caches.ts), as it does a purchase return's credit. A customer's note
 * moves its sale's own due, which those truths read already. Kept apart from the service so the ledgers import no more.
 */

const issuedSupplierNotes = and(eq(wholesaleNotes.party, "supplier"), eq(wholesaleNotes.status, "issued"));

/** Σ issued supplier notes of one supplier (0 for none). */
export async function supplierNoteCreditsOf(supplierId: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<string | null>`sum(${wholesaleNotes.amount})` })
    .from(wholesaleNotes)
    .where(and(issuedSupplierNotes, eq(wholesaleNotes.partyId, supplierId)));
  return row?.total == null ? 0 : Number(row.total);
}

/** Σ issued supplier notes by supplier (the reconcile's sweep); one supplier with `supplierId`. */
export async function supplierNoteCreditsBySupplier(supplierId?: string): Promise<Map<string, number>> {
  const rows = await getDb()
    .select({ id: wholesaleNotes.partyId, total: sql<string>`sum(${wholesaleNotes.amount})` })
    .from(wholesaleNotes)
    .where(and(issuedSupplierNotes, supplierId ? eq(wholesaleNotes.partyId, supplierId) : undefined))
    .groupBy(wholesaleNotes.partyId);
  return new Map(rows.map((row) => [row.id, Number(row.total)]));
}
