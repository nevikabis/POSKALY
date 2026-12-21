import { quantizeToCurrency } from "@/lib/intl/money";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { AdvanceRecoverySource } from "@/lib/hr/hr-values";

/**
 * The posting rules of payroll (docs/HRM_PLAN.md §4.7, §4.8), pure like
 * lib/accounting/postings.ts: the same document always gives the same journals
 * with the same keys, so the live post, the recovery drain and the nightly
 * reconcile post each once.
 *
 * Advances (W1-D, lib/hr/advances.ts):
 *
 *   advance given        Dr employee_advances (the employee) / Cr the money account
 *                        (cash, bank, or Cash in transit for a till's cash out)
 *   repaid in cash       Dr the money account                / Cr employee_advances (the employee)
 *   written off          Dr bad_debts                        / Cr employee_advances (the employee)
 *
 * A recovery from a pay run is not posted here: the pay run's own journal
 * credits employee_advances (W2-B adds its part to this file).
 *
 * The advance's lines sit at its branch (`account_location_id`: the cash
 * account's branch, else the employee's home branch when it was given), so an
 * advance and its recoveries net to nothing at that branch; a repayment's
 * money line sits at the branch whose cash took it. A reversed advance or
 * recovery keeps its journal and gets the mirror, dated when it was reversed.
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
export interface PayrollPlan {
  journals: Array<JournalDraft | null>;
  reversals: Array<{ ofKey: string; date?: Date | null; memo: string }>;
}

interface Reversible {
  status: "posted" | "reversed" | string;
  reversedAt?: Date | null;
  reversalReason?: string | null;
}

function reversalOf(draft: JournalDraft | null, doc: Reversible, fallback: Date, label: string): PayrollPlan["reversals"] {
  if (!draft || doc.status !== "reversed") return [];
  return [{ ofKey: draft.key, date: new Date(doc.reversedAt ?? fallback), memo: `Reversal of ${label}${doc.reversalReason ? `: ${doc.reversalReason}` : ""}` }];
}

// ---------------------------------------------------------------------------
// Advances
// ---------------------------------------------------------------------------

export interface AdvanceRecoveryLike extends Reversible {
  _id: unknown;
  seq: number;
  source: AdvanceRecoverySource;
  amount: number;
  /** When it happened: its day, at the moment it was recorded when that was the same day (as `documentInstant`). */
  at: Date;
  accountId?: unknown;
  accountLocationId?: unknown;
}

export interface EmployeeAdvanceLike extends Reversible {
  _id: unknown;
  number: string;
  employeeId: unknown;
  employeeName?: string | null;
  /** When it was given, as `documentInstant` dates a document. */
  givenAt: Date;
  amount: number;
  paidAccountId: unknown;
  accountLocationId?: unknown;
  note?: string | null;
  recoveries: AdvanceRecoveryLike[];
  updatedAt?: Date;
}

export const advanceGivenKey = (advanceId: unknown) => journalKey("employee_advance", String(advanceId), "given");
export const advanceRecoveryKey = (advanceId: unknown, recoveryId: unknown) => journalKey("employee_advance", String(advanceId), "recovery", String(recoveryId));

function party(advance: Pick<EmployeeAdvanceLike, "employeeId">) {
  return { partyType: "employee" as const, partyId: String(advance.employeeId) };
}

const who = (advance: Pick<EmployeeAdvanceLike, "employeeName">) => (advance.employeeName ? ` to ${advance.employeeName}` : "");

export function advanceGivenJournal(advance: EmployeeAdvanceLike, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  const amount = quantizeToCurrency(advance.amount, ctx.currency);
  const locationId = idOf(advance.accountLocationId);
  return draftOrNull({
    key: advanceGivenKey(advance._id),
    date: new Date(advance.givenAt),
    source: { kind: "employee_advance", id: String(advance._id), ref: advance.number },
    memo: `Advance ${advance.number}${who(advance)}${advance.note ? `: ${advance.note}` : ""}`,
    locationId,
    lines: [
      line(sys("employee_advances"), "debit", amount, { locationId, ...party(advance) }),
      line({ accountId: String(advance.paidAccountId) }, "credit", amount, { locationId }),
    ],
  });
}

/** A cash repayment's or a write-off's journal; null for a recovery from a pay run (its pay run posts it). */
export function advanceRecoveryJournal(advance: EmployeeAdvanceLike, recovery: AdvanceRecoveryLike, ctx: Pick<PostingContext, "currency">): JournalDraft | null {
  if (recovery.source === "pay_run") return null;
  const amount = quantizeToCurrency(recovery.amount, ctx.currency);
  const locationId = idOf(advance.accountLocationId);
  const debit =
    recovery.source === "cash"
      ? line({ accountId: String(recovery.accountId) }, "debit", amount, { locationId: idOf(recovery.accountLocationId) ?? locationId })
      : line(sys("bad_debts"), "debit", amount, { locationId, memo: "advance written off" });
  const what = recovery.source === "cash" ? "Repayment" : "Write-off";
  return draftOrNull({
    key: advanceRecoveryKey(advance._id, recovery._id),
    date: new Date(recovery.at),
    source: { kind: "employee_advance", id: String(advance._id), ref: advance.number },
    memo: `${what} ${recovery.seq} of advance ${advance.number}${advance.employeeName ? ` (${advance.employeeName})` : ""}`,
    locationId,
    lines: [debit, line(sys("employee_advances"), "credit", amount, { locationId, ...party(advance) })],
  });
}

/** The advance's journal, each cash repayment's and write-off's, and the mirror of each one reversed. */
export function advancePlan(advance: EmployeeAdvanceLike, ctx: Pick<PostingContext, "currency">): PayrollPlan {
  const given = advanceGivenJournal(advance, ctx);
  const fallback = advance.updatedAt ?? new Date(advance.givenAt);
  const recoveries = advance.recoveries.map((recovery) => ({ recovery, journal: advanceRecoveryJournal(advance, recovery, ctx) }));
  return {
    journals: [given, ...recoveries.map((entry) => entry.journal)],
    reversals: [
      // Recoveries first: an advance is reversed only once nothing is recovered on it.
      ...recoveries.flatMap(({ recovery, journal }) => reversalOf(journal, recovery, fallback, `recovery ${recovery.seq} of advance ${advance.number}`)),
      ...reversalOf(given, advance, fallback, `advance ${advance.number}`),
    ],
  };
}

/** What is still owed on an advance: what was given less what was recovered and written off. */
export function advanceBalance(advance: { amount: number; recovered: number; writtenOff: number; status: string }, currency: string): number {
  if (advance.status === "reversed") return 0;
  return quantizeToCurrency(advance.amount - advance.recovered - advance.writtenOff, currency);
}

/** The status an advance takes from what is left on it (a reversed one stays reversed). */
export function advanceStatusOf(advance: { amount: number; recovered: number; writtenOff: number; status: string }, currency: string): "open" | "recovered" | "written_off" | "reversed" {
  if (advance.status === "reversed") return "reversed";
  if (advanceBalance(advance, currency) > 0) return "open";
  return advance.writtenOff > 0 ? "written_off" : "recovered";
}

// ---------------------------------------------------------------------------
// Pay runs (W2-B, lib/hr/pay-runs.ts, pay-run-payments.ts, payroll-liabilities.ts)
// ---------------------------------------------------------------------------
//
//   approved        one journal per home branch, `pay_run:<run>:<branch>`, dated the period's last day:
//                   Dr each earning's and contribution's expense account (summed by account, minus lines in)
//                   Cr Employee advances (the employee)           what it took back of their advances
//                   Cr Payroll deductions payable (or the line's  what it kept back, and the business's
//                      own liability)                             own contributions
//                   Cr Income tax withheld                        HRM2: the income tax it kept back (kind `tax`)
//                   Cr Salaries payable (the employee)            their net pay
//   paid            `pay_run_payment:<payment>`: Dr Salaries payable (the employee) / Cr the money account
//   deductions out  `payroll_liability_payment:<id>`: Dr the liability / Cr the money account
//
// A void reverses the run's journals (dated when it was voided); a reversed payment gets its mirror.
//
// HRM2 provident fund and gratuity (docs/HRM2_PLAN.md §4.8, §4.9), by the line's kind:
//   pf_employee (deduction)          Cr Provident fund payable
//   pf_employer (business's)         Dr the expense / Cr Provident fund payable (negative when forfeited: the mirror)
//   pf_payout (earning)              Dr Provident fund payable (the business held it)
//   gratuity_provision (business's)  Dr the expense / Cr Gratuity provision (negative when released)
// A gratuity payout is an earning booked where its line says: Gratuity provision, or the expense.

/** The liability a provident fund or gratuity line is owed to (or, for a payout, paid from). */
const STATUTORY_ACCOUNTS: Partial<Record<string, SystemAccountKey>> = {
  pf_employee: "provident_fund_payable",
  pf_employer: "provident_fund_payable",
  pf_payout: "provident_fund_payable",
  gratuity_provision: "gratuity_provision",
};

/** A payslip line as the pay run's journal reads it. */
export interface PayRunItemPostingLike {
  section: "earning" | "deduction" | "employer";
  kind: string;
  amount: number;
  accountId?: string | null;
}

/** One person on a run: their home branch, their net pay and their lines. */
export interface PayRunLinePostingLike {
  employeeId: string;
  employeeName: string;
  locationId: string;
  net: number;
  items: PayRunItemPostingLike[];
}

export interface PayRunLike {
  _id: unknown;
  number: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  approvedAt?: Date | null;
  /** When its journals are dated (the period's last day). */
  postedAt: Date;
  voidedAt?: Date | null;
  voidReason?: string | null;
  updatedAt?: Date;
  lines: PayRunLinePostingLike[];
}

export const payRunKey = (runId: unknown, locationId: unknown) => journalKey("pay_run", String(runId), String(locationId));

/** Adds an amount to a line of a journal by its account and party (one line each). */
function adder() {
  const lines = new Map<string, JournalLineInput>();
  return {
    add(account: AccountRef, side: "debit" | "credit", amount: number, extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {}) {
      if (!amount) return;
      const signed = side === "debit" ? amount : -amount;
      const key = JSON.stringify([account, extra.partyId ?? null, extra.locationId ?? null]);
      const found = lines.get(key);
      const net = (found ? Number(found.debit ?? 0) - Number(found.credit ?? 0) : 0) + signed;
      lines.set(key, { account, ...extra, ...(net >= 0 ? { debit: net } : { credit: -net }) });
    },
    lines: () => [...lines.values()],
  };
}

/** The journals of an approved run: one per home branch, in the order of the branches' first lines. */
export function payRunJournals(run: PayRunLike, ctx: Pick<PostingContext, "currency">): JournalDraft[] {
  if (!run.approvedAt) return [];
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const byBranch = new Map<string, PayRunLinePostingLike[]>();
  for (const line of run.lines) byBranch.set(String(line.locationId), [...(byBranch.get(String(line.locationId)) ?? []), line]);
  const drafts: JournalDraft[] = [];
  for (const [locationId, lines] of byBranch) {
    const debits = adder();
    const credits = adder();
    for (const line of lines) {
      const employee = { partyType: "employee" as const, partyId: String(line.employeeId) };
      for (const item of line.items) {
        const amount = q(item.amount);
        const owedTo = STATUTORY_ACCOUNTS[item.kind];
        if (item.section === "earning") debits.add(owedTo ? sys(owedTo) : { accountId: String(item.accountId) }, "debit", amount, { locationId });
        else if (item.section === "employer") {
          debits.add({ accountId: String(item.accountId) }, "debit", amount, { locationId });
          credits.add(sys(owedTo ?? "payroll_liabilities"), "credit", amount, { locationId });
        } else if (item.kind === "advance_recovery") credits.add(sys("employee_advances"), "credit", amount, { locationId, ...employee });
        // HRM2 §4.7: income tax kept back is owed to the tax authority, in its own account.
        else if (item.kind === "tax") credits.add(sys("income_tax_payable"), "credit", amount, { locationId });
        else if (owedTo) credits.add(sys(owedTo), "credit", amount, { locationId });
        else credits.add(item.accountId ? { accountId: String(item.accountId) } : sys("payroll_liabilities"), "credit", amount, { locationId });
      }
      credits.add(sys("salaries_payable"), "credit", q(line.net), { locationId, ...employee });
    }
    const draft = draftOrNull({
      key: payRunKey(run._id, locationId),
      date: new Date(run.postedAt),
      source: { kind: "pay_run", id: String(run._id), ref: run.number },
      memo: `Pay run ${run.number} (${run.periodStart} to ${run.periodEnd})`,
      locationId,
      lines: [...debits.lines(), ...credits.lines()],
    });
    if (draft) drafts.push(draft);
  }
  return drafts;
}

/** An approved run's journals, and their mirrors once it is void (dated when it was voided). */
export function payRunPlan(run: PayRunLike, ctx: Pick<PostingContext, "currency">): PayrollPlan {
  const journals = payRunJournals(run, ctx);
  if (run.status !== "void") return { journals, reversals: [] };
  const when = new Date(run.voidedAt ?? run.updatedAt ?? run.postedAt);
  return {
    journals,
    reversals: journals.map((draft) => ({ ofKey: draft.key, date: when, memo: `Void of pay run ${run.number}${run.voidReason ? `: ${run.voidReason}` : ""}` })),
  };
}

export interface PayRunPaymentLike extends Reversible {
  _id: unknown;
  seq: number;
  runId: unknown;
  runNumber: string;
  employeeId: unknown;
  employeeName: string;
  /** The person's home branch, where their net pay is owed. */
  lineLocationId: unknown;
  at: Date;
  amount: number;
  accountId: unknown;
  /** The branch whose cash paid it; none for a bank. */
  accountLocationId?: unknown;
  reference?: string | null;
}

export const payRunPaymentKey = (paymentId: unknown) => journalKey("pay_run_payment", String(paymentId));

export function payRunPaymentPlan(payment: PayRunPaymentLike, ctx: Pick<PostingContext, "currency">): PayrollPlan {
  const amount = quantizeToCurrency(payment.amount, ctx.currency);
  const owedAt = idOf(payment.lineLocationId);
  const draft = draftOrNull({
    key: payRunPaymentKey(payment._id),
    date: new Date(payment.at),
    source: { kind: "pay_run_payment", id: String(payment._id), ref: payment.runNumber },
    memo: `Pay of ${payment.employeeName}, pay run ${payment.runNumber}${payment.reference ? ` (${payment.reference})` : ""}`,
    locationId: owedAt,
    lines: [
      line(sys("salaries_payable"), "debit", amount, { locationId: owedAt, partyType: "employee", partyId: String(payment.employeeId) }),
      line({ accountId: String(payment.accountId) }, "credit", amount, { locationId: idOf(payment.accountLocationId) ?? owedAt }),
    ],
  });
  return { journals: [draft], reversals: reversalOf(draft, payment, payment.at, `payment ${payment.seq} of pay run ${payment.runNumber}`) };
}

export interface PayrollLiabilityPaymentLike extends Reversible {
  _id: unknown;
  number: string;
  at: Date;
  amount: number;
  accountId: unknown;
  accountLocationId?: unknown;
  /** The liability it lowers; none is Payroll deductions payable. */
  liabilityAccountId?: unknown;
  reference?: string | null;
  note?: string | null;
}

export const payrollLiabilityPaymentKey = (id: unknown) => journalKey("payroll_liability_payment", String(id));

export function payrollLiabilityPaymentPlan(payment: PayrollLiabilityPaymentLike, ctx: Pick<PostingContext, "currency">): PayrollPlan {
  const amount = quantizeToCurrency(payment.amount, ctx.currency);
  const locationId = idOf(payment.accountLocationId);
  const liability = idOf(payment.liabilityAccountId);
  const draft = draftOrNull({
    key: payrollLiabilityPaymentKey(payment._id),
    date: new Date(payment.at),
    source: { kind: "payroll_liability_payment", id: String(payment._id), ref: payment.number },
    memo: `Payroll deductions paid out, ${payment.number}${payment.reference ? ` (${payment.reference})` : ""}${payment.note ? `: ${payment.note}` : ""}`,
    locationId,
    lines: [
      line(liability ? { accountId: liability } : sys("payroll_liabilities"), "debit", amount, { locationId }),
      line({ accountId: String(payment.accountId) }, "credit", amount, { locationId }),
    ],
  });
  return { journals: [draft], reversals: reversalOf(draft, payment, payment.at, payment.number) };
}
