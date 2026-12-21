import type { PostedStatus } from "@/lib/accounting/money-methods";
import { quantizeToCurrency } from "@/lib/intl/money";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { taxSettlements, TaxSettlementBranchJson } from "@/lib/pg/schema";

/**
 * The posting rule of a tax settlement (G15, lib/accounting/tax-settlements.ts),
 * pure like lib/accounting/postings.ts: the same document always gives the
 * same journal with the same key, so the live post, the recovery drain and
 * the nightly reconcile post it once.
 *
 * It clears each tax account's balance as of the period's end, branch by
 * branch (`byBranch`), against the money account:
 *
 *   Dr output_tax_payable        the output tax owed
 *   Dr withholding_tax_payable   the tax held back from suppliers (when included)
 *   Cr input_tax_receivable      the input tax reclaimed
 *   Cr the money account         what was paid (Dr: a refund received)
 *
 * A balance on the other side (more tax went back than was charged) swaps
 * its line's side. A reversed settlement keeps its journal and gets the
 * mirror, dated when it was reversed.
 */

export interface TaxSettlementRecord {
  _id: string;
  number: string;
  day: string;
  paidAt: Date;
  periodFrom: string;
  periodTo: string;
  outputTax: number;
  inputTax: number;
  withholdingTax: number;
  amount: number;
  currency: string;
  byBranch: TaxSettlementBranchJson[];
  accountId: string;
  accountLocationId: string | null;
  reference: string | null;
  note: string | null;
  status: PostedStatus;
  reversedAt: Date | null;
  reversedByName: string | null;
  reversalReason: string | null;
  createdByName: string | null;
  requestKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function taxSettlementRecordOf(row: typeof taxSettlements.$inferSelect): TaxSettlementRecord {
  return {
    _id: row._id,
    number: row.number,
    day: row.day,
    paidAt: row.paidAt,
    periodFrom: row.periodFrom,
    periodTo: row.periodTo,
    outputTax: Number(row.outputTax),
    inputTax: Number(row.inputTax),
    withholdingTax: Number(row.withholdingTax),
    amount: Number(row.amount),
    currency: row.currency,
    byBranch: row.byBranch ?? [],
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversedByName: row.reversedByName ?? null,
    reversalReason: row.reversalReason ?? null,
    createdByName: row.createdByName ?? null,
    requestKey: row.requestKey ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const sys = (systemKey: SystemAccountKey): AccountRef => ({ systemKey });

/** A line of `amount` on its normal side, or the other side when the amount is below zero. */
function signedLine(account: AccountRef, normal: "debit" | "credit", amount: number, extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {}): JournalLineInput {
  const side = amount >= 0 ? normal : normal === "debit" ? "credit" : "debit";
  return { account, [side]: Math.abs(amount), ...extra };
}

export const taxSettlementKey = (id: unknown) => journalKey("tax_settlement", String(id));

export function taxSettlementJournal(doc: TaxSettlementRecord, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const lines: JournalLineInput[] = [];
  for (const branch of doc.byBranch) {
    const at = { locationId: branch.locationId ?? null };
    lines.push(signedLine(sys("output_tax_payable"), "debit", q(branch.output), at));
    lines.push(signedLine(sys("withholding_tax_payable"), "debit", q(branch.withholding), at));
    lines.push(signedLine(sys("input_tax_receivable"), "credit", q(branch.input), at));
  }
  lines.push(signedLine({ accountId: String(doc.accountId) }, "credit", q(doc.amount), { locationId: doc.accountLocationId ?? null, memo: doc.reference ?? undefined }));
  const kept = lines.filter((entry) => Number(entry.debit ?? 0) !== 0 || Number(entry.credit ?? 0) !== 0);
  if (kept.length < 2) return null;
  return {
    key: taxSettlementKey(doc._id),
    date: new Date(doc.paidAt),
    source: { kind: "tax_settlement", id: String(doc._id), ref: doc.number },
    memo: `Tax settled ${doc.number} for ${doc.periodFrom} to ${doc.periodTo}${doc.reference ? ` (${doc.reference})` : ""}`,
    locationId: doc.accountLocationId ?? null,
    lines: kept,
  };
}

export function taxSettlementPlan(
  doc: TaxSettlementRecord,
  ctx: Pick<PostingContext, "currency">,
): { journals: Array<JournalDraft | null>; reversals: Array<{ ofKey: string; date?: Date | null; memo: string }> } {
  const journal = taxSettlementJournal(doc, ctx);
  return {
    journals: [journal],
    reversals:
      journal && doc.status === "reversed"
        ? [
            {
              ofKey: journal.key,
              date: new Date(doc.reversedAt ?? doc.updatedAt),
              memo: `Reversal of tax settlement ${doc.number}${doc.reversalReason ? `: ${doc.reversalReason}` : ""}`,
            },
          ]
        : [],
  };
}
