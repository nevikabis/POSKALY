import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { wholesaleNotes } from "@/lib/pg/schema";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { JournalDraft, PostingContext } from "../../accounting/postings";
import { journalKey, type AccountRef } from "../../accounting/journal-lines";
import { accountingContext } from "../../accounting/accounting-context";
import { dayStart } from "../../dates/business-time";
import { isValidId } from "../../ids";
import { quantizeToCurrency } from "../../intl/money";

/**
 * BT W2 Wholesale (D-764): what a credit or debit note posts, registered as the accounting event `wholesale_note` by
 * accounting/post-events.ts (`registerAccountingEvent(WHOLESALE_NOTE_POSTING, wholesaleNotePlan)`), after the note's
 * transaction queued it (wholesale-notes.ts):
 *
 *   customer credit   Dr Sales returns            / Cr Accounts receivable (the customer)
 *   customer debit    Dr Accounts receivable      / Cr Sales revenue
 *   supplier debit    Dr Accounts payable (the supplier) / Cr Purchase price variance
 *   supplier credit   the same as a supplier debit note
 *
 * At the invoice's branch, dated the note's business day. A voided note's journal is reversed, dated the void.
 */

export const WHOLESALE_NOTE_POSTING = "wholesale_note";
const sys = (key: string): AccountRef => ({ systemKey: key as SystemAccountKey });

export const wholesaleNoteKey = (id: string) => journalKey(WHOLESALE_NOTE_POSTING, id);

/** The two accounts of a note: [debit, credit]. */
export function noteAccounts(party: "customer" | "supplier", kind: "credit" | "debit"): [string, string] {
  if (party === "customer") return kind === "credit" ? ["sales_returns", "accounts_receivable"] : ["accounts_receivable", "sales_revenue"];
  return ["accounts_payable", "purchase_price_variance"];
}

export async function wholesaleNotePlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null>; reversals?: Array<{ ofKey: string; date: Date; memo: string }> }> {
  const [row] = isValidId(id) ? await getDb().select().from(wholesaleNotes).where(eq(wholesaleNotes._id, id)).limit(1) : [];
  if (!row) return { journals: [] };
  const { timezone } = await accountingContext();
  const amount = quantizeToCurrency(Number(row.amount), ctx.currency);
  const party = { partyType: row.party, partyId: row.partyId } as const;
  const [debit, credit] = noteAccounts(row.party, row.kind);
  const partyOn = (key: string) => (key === "accounts_receivable" || key === "accounts_payable" ? party : {});
  const memo = `${row.number} on ${row.invoiceNumber}`;
  const draft: JournalDraft = {
    key: wholesaleNoteKey(row._id),
    date: dayStart(String(row.day), timezone),
    source: { kind: WHOLESALE_NOTE_POSTING as JournalSourceKind, id: row._id, ref: row.number },
    memo: `${row.kind === "credit" ? "Credit" : "Debit"} note ${memo}`,
    locationId: row.locationId,
    lines: [
      { account: sys(debit), debit: amount, locationId: row.locationId, memo, ...partyOn(debit) },
      { account: sys(credit), credit: amount, locationId: row.locationId, memo, ...partyOn(credit) },
    ],
  };
  const reversals = row.status === "void" && row.voidedAt ? [{ ofKey: draft.key, date: new Date(row.voidedAt), memo: `Void of ${row.number}${row.voidReason ? `: ${row.voidReason}` : ""}` }] : [];
  return { journals: [draft], reversals };
}
