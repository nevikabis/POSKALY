import { quantizeToCurrency } from "@/lib/intl/money";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The posting rules of the owner's money and loans (Money review gap 16,
 * lib/accounting/owner-loans.ts), pure like lib/accounting/postings.ts: the
 * same document always gives the same journals with the same keys, so the
 * live post, the recovery drain and the nightly reconcile post each once.
 *
 *   owner_money capital   Dr the money account          / Cr owner_equity
 *   owner_money drawing   Dr owner_drawings             / Cr the money account
 *   loan received         Dr the money account          / Cr loans_payable
 *   loan repayment        Dr loans_payable (principal)
 *                         Dr interest_expense (interest) / Cr the money account
 *
 * The money account's line sits at the branch whose cash it is
 * (`cashBranchOf`, stored on the document), every other line at the
 * document's branch (none: the whole business). A reversed document keeps
 * its journal and gets its mirror, dated when it was reversed.
 */

const idOf = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const sys = (systemKey: SystemAccountKey): AccountRef => ({ systemKey });

function line(account: AccountRef, side: "debit" | "credit", amount: number, extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {}): JournalLineInput {
  return { account, [side]: amount, ...extra };
}

function draftOrNull(draft: JournalDraft): JournalDraft | null {
  const lines = draft.lines.filter((entry) => Number(entry.debit ?? 0) !== 0 || Number(entry.credit ?? 0) !== 0);
  return lines.length >= 2 ? { ...draft, lines } : null;
}

/** A plan as lib/accounting/post-events.ts runs it (`EventPlan`). */
export interface OwnerLoanPlan {
  journals: Array<JournalDraft | null>;
  reversals: Array<{ ofKey: string; date?: Date | null; memo: string }>;
}

interface Reversible {
  status: "posted" | "reversed";
  reversedAt?: Date | null;
  reversalReason?: string | null;
}

function reversalOf(draft: JournalDraft | null, doc: Reversible, fallback: Date, label: string): OwnerLoanPlan["reversals"] {
  if (!draft || doc.status !== "reversed") return [];
  return [{ ofKey: draft.key, date: new Date(doc.reversedAt ?? fallback), memo: `Reversal of ${label}${doc.reversalReason ? `: ${doc.reversalReason}` : ""}` }];
}

// ---------------------------------------------------------------------------
// Owner's money
// ---------------------------------------------------------------------------

export interface OwnerMoneyLike extends Reversible {
  _id: unknown;
  number: string;
  kind: "capital" | "drawing";
  movedAt: Date;
  amount: number;
  accountId: unknown;
  accountLocationId?: unknown;
  locationId?: unknown;
  ownerName?: string | null;
  note?: string | null;
  updatedAt?: Date;
}

export const ownerMoneyKey = (id: unknown) => journalKey("owner_money", String(id));

export function ownerMoneyJournal(doc: OwnerMoneyLike, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  const amount = quantizeToCurrency(doc.amount, ctx.currency);
  const locationId = idOf(doc.locationId);
  const money: AccountRef = { accountId: String(doc.accountId) };
  const moneyAt = idOf(doc.accountLocationId) ?? locationId;
  const who = doc.ownerName ? ` (${doc.ownerName})` : "";
  const what = doc.kind === "capital" ? "Owner put money in" : "Owner took money out";
  return draftOrNull({
    key: ownerMoneyKey(doc._id),
    date: new Date(doc.movedAt),
    source: { kind: "owner_money", id: String(doc._id), ref: doc.number },
    memo: `${what} ${doc.number}${who}${doc.note ? `: ${doc.note}` : ""}`,
    locationId,
    lines:
      doc.kind === "capital"
        ? [line(money, "debit", amount, { locationId: moneyAt }), line(sys("owner_equity"), "credit", amount, { locationId })]
        : [line(sys("owner_drawings"), "debit", amount, { locationId }), line(money, "credit", amount, { locationId: moneyAt })],
  });
}

export function ownerMoneyPlan(doc: OwnerMoneyLike, ctx: Pick<PostingContext, "currency">): OwnerLoanPlan {
  const journal = ownerMoneyJournal(doc, ctx);
  return { journals: [journal], reversals: reversalOf(journal, doc, doc.updatedAt ?? new Date(doc.movedAt), `owner's money ${doc.number}`) };
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

export interface LoanRepaymentLike extends Reversible {
  _id: unknown;
  seq: number;
  paidAt: Date;
  principal: number;
  interest: number;
  accountId: unknown;
  accountLocationId?: unknown;
  note?: string | null;
}

export interface LoanLike extends Reversible {
  _id: unknown;
  number: string;
  lenderName: string;
  receivedAt: Date;
  amount: number;
  accountId: unknown;
  accountLocationId?: unknown;
  locationId?: unknown;
  note?: string | null;
  repayments: LoanRepaymentLike[];
  updatedAt?: Date;
}

export const loanReceivedKey = (loanId: unknown) => journalKey("loan", String(loanId), "received");
export const loanRepaymentKey = (loanId: unknown, repaymentId: unknown) => journalKey("loan", String(loanId), "repay", String(repaymentId));

export function loanReceivedJournal(loan: LoanLike, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  const amount = quantizeToCurrency(loan.amount, ctx.currency);
  const locationId = idOf(loan.locationId);
  return draftOrNull({
    key: loanReceivedKey(loan._id),
    date: new Date(loan.receivedAt),
    source: { kind: "loan", id: String(loan._id), ref: loan.number },
    memo: `Loan ${loan.number} from ${loan.lenderName}${loan.note ? `: ${loan.note}` : ""}`,
    locationId,
    lines: [
      line({ accountId: String(loan.accountId) }, "debit", amount, { locationId: idOf(loan.accountLocationId) ?? locationId }),
      line(sys("loans_payable"), "credit", amount, { locationId }),
    ],
  });
}

export function loanRepaymentJournal(loan: LoanLike, repayment: LoanRepaymentLike, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const principal = q(repayment.principal);
  const interest = q(repayment.interest);
  const locationId = idOf(loan.locationId);
  return draftOrNull({
    key: loanRepaymentKey(loan._id, repayment._id),
    date: new Date(repayment.paidAt),
    source: { kind: "loan", id: String(loan._id), ref: loan.number },
    memo: `Repayment ${repayment.seq} of loan ${loan.number} to ${loan.lenderName}${repayment.note ? `: ${repayment.note}` : ""}`,
    locationId,
    lines: [
      line(sys("loans_payable"), "debit", principal, { locationId, memo: "principal" }),
      line(sys("interest_expense"), "debit", interest, { locationId, memo: "interest" }),
      line({ accountId: String(repayment.accountId) }, "credit", q(principal + interest), { locationId: idOf(repayment.accountLocationId) ?? locationId }),
    ],
  });
}

/** The loan's journal, each repayment's, and the mirror of each one reversed. */
export function loanPlan(loan: LoanLike, ctx: Pick<PostingContext, "currency">): OwnerLoanPlan {
  const received = loanReceivedJournal(loan, ctx);
  const fallback = loan.updatedAt ?? new Date(loan.receivedAt);
  const repayments = loan.repayments.map((repayment) => ({ repayment, journal: loanRepaymentJournal(loan, repayment, ctx) }));
  return {
    journals: [received, ...repayments.map((entry) => entry.journal)],
    reversals: [
      // Repayments first: a loan is reversed only once nothing is repaid on it.
      ...repayments.flatMap(({ repayment, journal }) => reversalOf(journal, repayment, fallback, `repayment ${repayment.seq} of loan ${loan.number}`)),
      ...reversalOf(received, loan, fallback, `loan ${loan.number}`),
    ],
  };
}

/** What is left to repay on a loan: what it lent less the principal repaid. */
export function loanBalance(loan: Pick<LoanLike, "amount" | "status"> & { repaidPrincipal: number }, currency: string): number {
  if (loan.status === "reversed") return 0;
  return quantizeToCurrency(loan.amount - loan.repaidPrincipal, currency);
}
