import "server-only";

import { and, asc, count, desc, eq, gt, inArray, isNotNull, ne, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { businessDay, monthDays } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import {
  accountingRecoveries,
  customerReceipts,
  customerWriteOffs,
  employeeAdvances,
  expenses,
  fiscalPeriods,
  fixedAssets,
  fundTransfers,
  giftCards,
  goodsReceipts,
  journals,
  loans,
  loyaltyTransactions,
  openingBalances,
  openingDues,
  ownerMoney,
  payRunLines,
  payRunPayments,
  payRuns,
  payrollLiabilityPayments,
  purchaseReturns,
  registerSessions,
  saleReturns,
  sales,
  stockAdjustments,
  stockCounts,
  stockLevels,
  storeCreditAccounts,
  storeCreditTransactions,
  supplierBills,
  supplierPayments,
  taxSettlements,
  transfers,
} from "@/lib/pg/schema";
import { accountingRecoveryRecordOf, fiscalPeriodRecordOf, type AccountingRecoveryRecord } from "@/lib/accounting/books-records";
import { reconcileBalanceCaches } from "@/lib/accounting/balance-caches";
import { getCronJobsHealth } from "@/lib/cron/health";
import { stockValuation } from "@/lib/inventory/valuation";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { accountBalance, ALL_BRANCHES, trialBalance } from "@/lib/accounting/trial-balance";
import { reconcileAccounting, type ReconcileReport } from "@/lib/accounting/reconcile";
import { recordRecovery, replayAccountingEvent, type EventOutcome } from "@/lib/accounting/post-events";
import { ConflictError } from "@/lib/api/errors";
import { auditCreate, type AuditContext } from "@/lib/audit";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";

/**
 * The books check (BRIEF §11 G3; main-app's `financeReliabilityReport`,
 * re-homed on journals): whether the journals still say what the documents
 * behind them say, and what is waiting to be posted.
 *
 * - **Documents → journals** (the slow part, on demand, with a time budget):
 *   the reconcile's dry run over every document: a journal missing, one that
 *   differs from the rules, one its document no longer posts, a document
 *   the rules cannot post.
 * - **Journals → documents**: a journal whose document is gone.
 * - **One currency**: a journal kept in a currency other than the books'.
 * - **Unbalanced sets**: a journal whose lines do not balance (one that did
 *   not come through `postJournal`), a line with both sides, a reversal that
 *   does not mirror what it reverses; the trial balance.
 * - **Recovery rows**: postings that failed and wait to be tried again.
 * - **Closed months**: each read again from the journals against what its
 *   close recorded (they must be equal: journals dated in a closed month
 *   after its close land in the open one).
 * - **Impossible balances** (main-app's `findLedgerAnomalies`): a cash or
 *   bank account below zero, inventory below zero, a liability below zero.
 * - **Balance caches** (G2): a customer's due or a supplier's payable kept on
 *   the record, against its documents (the reconcile rebuilds them).
 * - **Control accounts**: an account that stands for a list of balances,
 *   against the list (inventory and the stock valuation; the gift card,
 *   points and store credit liabilities and what customers hold). G2
 *   registers receivables and payables (`registerControlCheck`).
 * - **The background jobs the books lean on**: the nightly reconcile and the
 *   drain of waiting postings. Not scheduled, nothing above is ever repaired.
 *
 * Read-only. Each finding says how it is fixed: post it (a replay, which
 * posts only what is missing), rebuild its kind (`pnpm accounting:reconcile
 * --rebuild --kind=<kind>`), or review by hand. Like the books' other
 * business-wide figures, it is for a person who sees every branch.
 */

export const RELIABILITY_RULES_VERSION = 1;

export type ReliabilityIssueKind =
  | "missing"
  | "mismatched"
  | "orphan"
  | "unbalanced"
  | "planFailed"
  | "recovery"
  | "closedPeriod"
  | "negativeBalance"
  | "control"
  | "balanceCache"
  | "currency";

export type ReliabilityRepair = "replay" | "rebuild" | "review";

export interface ReliabilityIssue {
  kind: ReliabilityIssueKind;
  severity: "error" | "warning";
  /** The reconcile kind (a document's) or the journal source kind. */
  source?: string;
  sourceId?: string;
  key?: string;
  journal?: { id?: string; number?: string };
  /** An account, for balances and control accounts. */
  account?: { id?: string; code?: string; name?: string; systemKey?: SystemAccountKey | null };
  amount?: number;
  detail: string;
  repair: ReliabilityRepair;
  /** The command that fixes it, when one does. */
  command?: string;
}

export interface ControlCheckResult {
  account: SystemAccountKey;
  /** The account's balance in the books (signed by its type). */
  books: number;
  /** What the records it stands for add up to. */
  subLedger: number;
  note?: string;
}

export type ControlCheck = () => Promise<ControlCheckResult>;

const controlChecks = new Map<string, { account: SystemAccountKey; check: ControlCheck }>();

/**
 * Adds a control account check (G2: receivables, payables, advances). The
 * check reads the books with `accountBalance(ALL_BRANCHES, …)` and its
 * records however it keeps them; a difference is a finding. `account` names
 * the row when the check itself fails.
 */
export function registerControlCheck(key: string, account: SystemAccountKey, check: ControlCheck): void {
  controlChecks.set(key, { account, check });
}

/** Whether ids of a journal source kind still name a document: the ones that do. */
export type DocumentExists = (ids: string[]) => Promise<Set<string>>;

const documentKinds = new Map<string, DocumentExists>();

/** Tells the check where a journal source kind's documents live (G2: its kinds). */
export function registerJournalDocuments(kind: string, exists: DocumentExists): void {
  documentKinds.set(kind, exists);
}

function existsIn(...tables: Array<{ _id: PgColumn }>): DocumentExists {
  return async (ids) => {
    const found = new Set<string>();
    if (ids.length === 0) return found;
    for (const table of tables) {
      const rows = await getDb()
        .select({ _id: table._id })
        .from(table as never)
        .where(inArray(table._id, ids));
      for (const row of rows) found.add(String(row._id));
    }
    return found;
  };
}

registerJournalDocuments("sale", existsIn(sales));
registerJournalDocuments("sale_return", existsIn(saleReturns));
registerJournalDocuments("register_session", existsIn(registerSessions));
registerJournalDocuments("loyalty", existsIn(loyaltyTransactions));
// A gift card's journal names the card, not its transaction.
registerJournalDocuments("gift_card", existsIn(giftCards));
registerJournalDocuments("store_credit", existsIn(storeCreditTransactions));
registerJournalDocuments("goods_receipt", existsIn(goodsReceipts));
registerJournalDocuments("supplier_bill", existsIn(supplierBills));
registerJournalDocuments("purchase_return", existsIn(purchaseReturns));
registerJournalDocuments("stock_adjustment", existsIn(stockAdjustments));
// A count's adjustment names the count (or the adjustment, for one made without a count document).
registerJournalDocuments("stock_count", existsIn(stockCounts, stockAdjustments));
registerJournalDocuments("transfer", existsIn(transfers));
// G2's documents.
registerJournalDocuments("customer_receipt", existsIn(customerReceipts));
registerJournalDocuments("supplier_payment", existsIn(supplierPayments));
registerJournalDocuments("expense", existsIn(expenses));
registerJournalDocuments("fund_transfer", existsIn(fundTransfers));
registerJournalDocuments("opening_balance", existsIn(openingBalances));
registerJournalDocuments("opening_due", existsIn(openingDues));
// Money review gap 1: a customer's dues written off.
registerJournalDocuments("customer_write_off", existsIn(customerWriteOffs));
// 2026-10-19: a fixed asset's purchase, depreciation and sale.
registerJournalDocuments("fixed_asset", existsIn(fixedAssets));
// Money review gap 16: the owner's money, and a loan (its repayments' journals name the loan).
registerJournalDocuments("owner_money", existsIn(ownerMoney));
registerJournalDocuments("loan", existsIn(loans));
// G15: a tax period settled.
registerJournalDocuments("tax_settlement", existsIn(taxSettlements));
// HRM W1-D: an advance given to an employee (its repayments' and write-offs' journals name the advance).
registerJournalDocuments("employee_advance", existsIn(employeeAdvances));
// HRM W2-B: a pay run (its journals name the run), each payment of a person's pay, each payment of the deductions.
registerJournalDocuments("pay_run", existsIn(payRuns));
registerJournalDocuments("pay_run_payment", existsIn(payRunPayments));
registerJournalDocuments("payroll_liability_payment", existsIn(payrollLiabilityPayments));

/** Σ of a SQL expression over rows of a table that match, as a number (0 for none). */
async function sumWhere(expression: SQL, from: { _id: PgColumn }, where?: SQL): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<string | null>`sum(${expression})` })
    .from(from as never)
    .where(where);
  return row?.total ? parseNumeric(row.total) : 0;
}

const SYSTEM_VIEWER = {
  userId: "system",
  name: "Books check",
  scope: ALL_BRANCHES,
  permissions: ["inventory.view", "products.view_cost"],
  canViewCost: true,
};

/**
 * Inventory against the stock ledger. I1's valuation values positive stock
 * only (units oversold are reported apart), while the books took those units
 * out at their cost when the till sold them: so the records side here is the
 * valuation less what the oversold units cost (their branch's average). An
 * oversold branch then reads the same on both sides until it is restocked.
 */
registerControlCheck("inventory", "inventory", async () => {
  const valuation = await stockValuation({ groupBy: "location" }, SYSTEM_VIEWER);
  const oversoldValue = await sumWhere(
    sql`${stockLevels.onHand} * ${stockLevels.avgCost}`,
    stockLevels,
    and(sql`${stockLevels.onHand} < 0`, isNotNull(stockLevels.avgCost)),
  );
  const oversold = { value: oversoldValue };
  // Units shipped and not yet received (or written off) left the source's stock but not the books' total:
  // a transfer moves their value to the receiving branch as it ships (gap 6). They count at what a unit
  // cost when it shipped (RV-REL-C M8).
  const { rows: transitRows } = await getDb().execute<{ value: string | null; units: string | null; unknown_units: string | null }>(sql`
    select sum(units * coalesce(cost, 0)) as value, sum(units) as units, sum(case when cost is null then units else 0 end) as unknown_units
    from (
      select items.unit_cost as cost, items.quantity - (coalesce(items.received_quantity, 0) + coalesce(items.rejected_quantity, 0)) as units
      from transfer_items items join transfers on transfers.id = items.transfer_id
      where transfers.status = 'in_transit'
    ) moving
    where units > 0`);
  const transitRow = transitRows[0];
  const transit = transitRow?.units
    ? {
        value: transitRow.value ? parseNumeric(transitRow.value) : 0,
        units: parseNumeric(transitRow.units),
        unknownUnits: transitRow.unknown_units ? parseNumeric(transitRow.unknown_units) : 0,
      }
    : undefined;
  const notes = [
    transit?.units ? `${transit.units} units in transit between branches, counted at their cost when shipped` : "",
    transit?.unknownUnits ? `${transit.unknownUnits} of them without a cost` : "",
    valuation.total.unknownCostUnits ? `${valuation.total.unknownCostUnits} units without a cost are in neither` : "",
    valuation.total.negativeUnits ? `${valuation.total.negativeUnits} units oversold, counted at their cost` : "",
  ].filter(Boolean);
  return {
    account: "inventory",
    books: await accountBalance(ALL_BRANCHES, { systemKey: "inventory" }),
    subLedger: valuation.total.value + (oversold?.value ?? 0) + (transit?.value ?? 0),
    note: notes.length ? notes.join("; ") : undefined,
  };
});


// R8 (G8): a card keeps the currency it was issued in. Only the books' currency is held against the
// books; what cards in another currency hold is named in the note, never added in as the same money.
registerControlCheck("gift_cards", "gift_card_liability", async () => {
  const [{ currency }, grouped] = await Promise.all([
    accountingContext(),
    getDb()
      .select({ _id: giftCards.currency, total: sql<string>`sum(${giftCards.balance})`, cards: count() })
      .from(giftCards)
      .where(gt(giftCards.balance, 0))
      .groupBy(giftCards.currency)
      .orderBy(asc(sql`${giftCards.currency} collate "C"`)),
  ]);
  const rows = grouped.map((row) => ({ _id: row._id, total: parseNumeric(row.total), cards: row.cards }));
  const others = rows.filter((row) => row._id !== currency);
  return {
    account: "gift_card_liability",
    books: await accountBalance(ALL_BRANCHES, { systemKey: "gift_card_liability" }),
    subLedger: rows.find((row) => row._id === currency)?.total ?? 0,
    note: others.length
      ? `not counted: ${others.map((row) => `${row.cards} ${row.cards === 1 ? "card" : "cards"} in ${row._id} holding ${quantizeToCurrency(row.total, row._id)}`).join("; ")} (the books are kept in ${currency})`
      : undefined,
  };
});

registerControlCheck("loyalty", "loyalty_liability", async () => ({
  account: "loyalty_liability",
  books: await accountBalance(ALL_BRANCHES, { systemKey: "loyalty_liability" }),
  subLedger: await sumWhere(sql`${loyaltyTransactions.value}`, loyaltyTransactions),
}));

// HRM W1-D (docs/HRM_PLAN.md §4.7): what employees still owe on their advances, every one not reversed:
// given less what was repaid in cash, taken from a pay run and written off (each lowers the account).
registerControlCheck("employee_advances", "employee_advances", async () => ({
  account: "employee_advances",
  books: await accountBalance(ALL_BRANCHES, { systemKey: "employee_advances" }),
  subLedger: await sumWhere(
    sql`${employeeAdvances.amount} - ${employeeAdvances.recovered} - ${employeeAdvances.writtenOff}`,
    employeeAdvances,
    ne(employeeAdvances.status, "reversed"),
  ),
}));

// HRM W2-B (docs/HRM_PLAN.md §4.7): the net pay still owed, on every pay run approved (paid in part or in
// full included): each line's net less what was paid on it. A void run's lines are no longer active.
registerControlCheck("salaries_payable", "salaries_payable", async () => ({
  account: "salaries_payable",
  books: await accountBalance(ALL_BRANCHES, { systemKey: "salaries_payable" }),
  subLedger: await sumWhere(
    sql`${payRunLines.net} - ${payRunLines.paid}`,
    payRunLines,
    and(eq(payRunLines.active, true), sql`exists (select 1 from ${payRuns} where ${payRuns._id} = ${payRunLines.payRunId} and ${payRuns.status} in ('approved', 'part_paid', 'paid'))`),
  ),
}));

registerControlCheck("store_credit", "store_credit_payable", async () => ({
  account: "store_credit_payable",
  books: await accountBalance(ALL_BRANCHES, { systemKey: "store_credit_payable" }),
  subLedger: await sumWhere(sql`${storeCreditAccounts.balance}`, storeCreditAccounts),
}));

// G2: what customers owe and hold, what suppliers are owed and hold.
registerControlCheck("receivables", "accounts_receivable", async () => {
  // Credit and deposit dues of sales not voided (a receipt lowers a sale's due as it pays it, and a
  // write-off as it gives it up, Money review gap 1: Cr AR both), and customers' opening dues still owed.
  const [saleDues, openings] = await Promise.all([
    sumWhere(sql`${sales.due}`, sales, and(ne(sales.status, "voided"), gt(sales.due, 0))),
    sumWhere(sql`${openingDues.due}`, openingDues, and(eq(openingDues.partyType, "customer"), eq(openingDues.status, "posted"), gt(openingDues.due, 0))),
  ]);
  return {
    account: "accounts_receivable",
    books: await accountBalance(ALL_BRANCHES, { systemKey: "accounts_receivable" }),
    subLedger: saleDues + openings,
    note: openings > 0 ? "includes opening dues" : undefined,
  };
});

registerControlCheck("customer_advances", "customer_advances", async () => {
  // Receipts not applied yet (nor paid back: a refund lowers `unallocatedAmount`, Money review gap 2),
  // and T1's exchange credit not spent: a return refunded as an
  // exchange holds its refund here until a sale (not voided) spends it, or it is settled by hand
  // (store credit or cash, Q1).
  const [receipts, exchanged, settled, spent] = await Promise.all([
    sumWhere(sql`${customerReceipts.unallocatedAmount}`, customerReceipts, eq(customerReceipts.status, "posted")),
    sumWhere(sql`${saleReturns.refundAmount}`, saleReturns, eq(saleReturns.refundMethod, "exchange")),
    sumWhere(sql`${saleReturns.exchangeSettled}`, saleReturns, and(eq(saleReturns.refundMethod, "exchange"), gt(saleReturns.exchangeSettled, 0))),
    (async () => {
      const { rows } = await getDb().execute<{ total: string | null }>(sql`
        select sum(tenders.amount) as total
        from sale_tenders tenders join sales on sales.id = tenders.sale_id
        where sales.status <> 'voided' and jsonb_typeof(tenders.meta -> 'exchangeReturnId') = 'string'`);
      return rows[0]?.total ? parseNumeric(rows[0].total) : 0;
    })(),
  ]);
  return {
    account: "customer_advances",
    books: await accountBalance(ALL_BRANCHES, { systemKey: "customer_advances" }),
    subLedger: receipts + exchanged - settled - spent,
    note: exchanged > 0 ? "receipt advances and exchange credit not spent yet" : undefined,
  };
});

registerControlCheck("payables", "accounts_payable", async () => {
  // Open bills and suppliers' opening dues, less a return's credit no bill took, plus expenses
  // entered as not paid yet.
  const [bills, openings, credits, unpaid] = await Promise.all([
    sumWhere(sql`${supplierBills.dueAmount}`, supplierBills, gt(supplierBills.dueAmount, 0)),
    sumWhere(sql`${openingDues.due}`, openingDues, and(eq(openingDues.partyType, "supplier"), eq(openingDues.status, "posted"), gt(openingDues.due, 0))),
    sumWhere(sql`${purchaseReturns.unappliedCredit}`, purchaseReturns, gt(purchaseReturns.unappliedCredit, 0)),
    sumWhere(
      sql`${expenses.amount}`,
      expenses,
      and(eq(expenses.status, "active"), sql`${expenses.paidAccountId} is null`, sql`${expenses.settlementSeq} is null`),
    ),
  ]);
  const notes = [unpaid > 0 ? "expenses not paid yet" : null, openings > 0 ? "opening dues" : null].filter(Boolean);
  return {
    account: "accounts_payable",
    books: await accountBalance(ALL_BRANCHES, { systemKey: "accounts_payable" }),
    subLedger: bills + openings - credits + unpaid,
    note: notes.length ? `includes ${notes.join(" and ")}` : undefined,
  };
});

registerControlCheck("supplier_advances", "supplier_advances", async () => ({
  account: "supplier_advances",
  books: await accountBalance(ALL_BRANCHES, { systemKey: "supplier_advances" }),
  subLedger: await sumWhere(sql`${supplierPayments.unallocatedAmount}`, supplierPayments, ne(supplierPayments.status, "reversed")),
}));

export interface ReliabilityRecovery {
  key: string;
  event: string;
  sourceId: string;
  attempts: number;
  error: string;
  lastAttemptAt: string;
  nextAttemptAt: string;
  due: boolean;
}

export interface ClosedPeriodCheck {
  label: string;
  from: string;
  to: string;
  snapshot: { income: number; expenses: number; net: number; totalDebit: number; totalCredit: number };
  now: { income: number; expenses: number; net: number; totalDebit: number; totalCredit: number };
  /** Accounts whose balance at the month's end differs from the close's, first few. */
  accounts: Array<{ accountId: string; code: string; name: string; snapshot: number; now: number }>;
  matches: boolean;
  /** The close drew its line and has not recorded its figures (still closing, or its process died). */
  pending?: boolean;
}

/** The background jobs the books lean on: missing journals posted nightly, waiting postings drained. */
export const BOOKS_JOBS = ["accounting-reconcile", "accounting-recoveries"] as const;

export interface ReliabilityJob {
  job: string;
  description: string;
  lastRunAt: string | null;
  stale: boolean;
  failing: boolean;
  consecutiveFailures: number;
  lastError?: string;
}

export interface ControlCheckRow extends ControlCheckResult {
  key: string;
  difference: number;
  matches: boolean;
  error?: string;
}

export interface ReliabilityReport {
  rulesVersion: number;
  generatedAt: string;
  currency: string;
  trialBalance: { debit: number; credit: number; balanced: boolean };
  journals: number;
  /** The documents check, when it ran. */
  documents: {
    ran: boolean;
    stoppedEarly: boolean;
    checked: Record<string, number>;
  };
  recoveries: ReliabilityRecovery[];
  closedPeriods: ClosedPeriodCheck[];
  controls: ControlCheckRow[];
  jobs: ReliabilityJob[];
  issues: ReliabilityIssue[];
  counts: Partial<Record<ReliabilityIssueKind, number>>;
}

const LIST_LIMIT = 500;

/** Journals whose lines do not balance, carry both sides, or disagree with their amount. */
async function unbalancedJournals(): Promise<ReliabilityIssue[]> {
  // The amount is the event's: the inter-branch lines the writer derives are not in it (journal-lines.ts interBranchLines).
  const { rows } = await getDb().execute<{ id: string; number: string; key: string; source_kind: string; source_id: string | null; debit: string; credit: string; two_sided: string }>(sql`
    select journals.id, journals.number, journals.key, journals.source_kind, journals.source_id,
      totals.debit, totals.credit, totals.two_sided
    from journals
    join (
      select journal_id,
        sum(debit) as debit,
        sum(credit) as credit,
        sum(case when coalesce(system_key, '') <> 'inter_branch' then debit else 0 end) as event_debit,
        count(*) filter (where (debit > 0 and credit > 0) or (debit <= 0 and credit <= 0)) as two_sided
      from journal_lines
      group by journal_id
    ) totals on totals.journal_id = journals.id
    where totals.two_sided > 0
      or abs(totals.debit - totals.credit) > 0.000001
      or abs(totals.event_debit - journals.amount) > 0.005
    limit ${LIST_LIMIT}`);
  return rows.map((row) => {
    const debit = parseNumeric(row.debit);
    const credit = parseNumeric(row.credit);
    const twoSided = Number(row.two_sided);
    return {
      kind: "unbalanced" as const,
      severity: "error" as const,
      source: row.source_kind,
      sourceId: row.source_id ?? undefined,
      key: row.key,
      journal: { id: row.id, number: row.number },
      amount: Math.round((debit - credit) * 1e6) / 1e6,
      detail: twoSided > 0 ? `${twoSided} line(s) carry both sides or neither` : `Debits ${debit} and credits ${credit} differ`,
      repair: "review" as const,
    };
  });
}

/** Reversals whose lines do not mirror the journal they reverse (account by account). */
async function crookedReversals(): Promise<ReliabilityIssue[]> {
  const { rows } = await getDb().execute<{ id: string; number: string; key: string; source_kind: string; source_id: string | null; off: string }>(sql`
    select reversal.id, reversal.number, reversal.key, reversal.source_kind, reversal.source_id, sum(abs(nets.net)) as off
    from journals reversal
    join (
      select pair.reversal_id, lines.account_id, sum(lines.debit - lines.credit) as net
      from (select id as reversal_id, id as journal_id from journals where reversal_of is not null
            union all
            select id as reversal_id, reversal_of as journal_id from journals where reversal_of is not null) pair
      join journal_lines lines on lines.journal_id = pair.journal_id
      group by pair.reversal_id, lines.account_id
      having abs(sum(lines.debit - lines.credit)) > 0.000001
    ) nets on nets.reversal_id = reversal.id
    group by reversal.id, reversal.number, reversal.key, reversal.source_kind, reversal.source_id
    limit ${LIST_LIMIT}`);
  return rows.map((row) => ({
    kind: "unbalanced" as const,
    severity: "error" as const,
    source: row.source_kind,
    sourceId: row.source_id ?? undefined,
    key: row.key,
    journal: { id: row.id, number: row.number },
    amount: parseNumeric(row.off),
    detail: "The reversal does not mirror the journal it reverses",
    repair: "review" as const,
  }));
}

/** Live journals whose document is gone. */
async function orphanJournals(): Promise<ReliabilityIssue[]> {
  const issues: ReliabilityIssue[] = [];
  for (const [name, exists] of documentKinds) {
    const kind = name as JournalSourceKind;
    const ids = (
      await getDb()
        .selectDistinct({ sourceId: journals.sourceId })
        .from(journals)
        .where(and(eq(journals.sourceKind, kind), isNotNull(journals.sourceId)))
    ).map((row) => row.sourceId!);
    for (let start = 0; start < ids.length && issues.length < LIST_LIMIT; start += 500) {
      const batch = ids.slice(start, start + 500);
      const found = await exists(batch);
      const missing = batch.filter((id) => !found.has(id));
      if (missing.length === 0) continue;
      const orphans = await getDb()
        .select({ _id: journals._id, number: journals.number, key: journals.key, sourceId: journals.sourceId })
        .from(journals)
        .where(and(eq(journals.sourceKind, kind), inArray(journals.sourceId, missing)))
        .limit(LIST_LIMIT);
      for (const journal of orphans) {
        issues.push({
          kind: "orphan",
          severity: "error",
          source: kind,
          sourceId: journal.sourceId ?? undefined,
          key: journal.key,
          journal: { id: journal._id, number: journal.number },
          detail: "The document behind this journal no longer exists",
          repair: "review",
        });
      }
    }
  }
  return issues.slice(0, LIST_LIMIT);
}

/**
 * Journals kept in a currency other than the books' base currency. Settings
 * fix the currency from the first journal (`assertBooksSettingsChange`); one
 * changed before that, or a restored dump, leaves these. No report converts,
 * so every statement adds them as the base currency's money: one finding per
 * currency, naming its first journal.
 */
export async function foreignCurrencyJournals(currency: string): Promise<ReliabilityIssue[]> {
  const { rows } = await getDb().execute<{ currency: string; journals: string; first_id: string; first_number: string; first_day: string }>(sql`
    select distinct on (currency) currency,
      count(*) over (partition by currency) as journals,
      id as first_id, number as first_number, day::text as first_day
    from journals
    where currency <> ${currency}
    order by currency, day, id`);
  return rows.map((row) => {
    const count = Number(row.journals);
    return {
      kind: "currency" as const,
      severity: "error" as const,
      key: row.currency,
      journal: { id: row.first_id, number: row.first_number },
      detail:
        count === 1
          ? `1 journal is kept in ${row.currency}, not the books' ${currency} (on ${row.first_day}): every statement adds it as ${currency}`
          : `${count} journals are kept in ${row.currency}, not the books' ${currency} (the first on ${row.first_day}): every statement adds them as ${currency}`,
      repair: "review" as const,
    };
  });
}

async function recoveryRows(now: Date): Promise<ReliabilityRecovery[]> {
  const rows = (
    await getDb()
      .select()
      .from(accountingRecoveries)
      .orderBy(asc(accountingRecoveries.nextAttemptAt), asc(accountingRecoveries._id))
      .limit(LIST_LIMIT)
  ).map(accountingRecoveryRecordOf);
  return rows.map((row) => ({
    key: row.key,
    event: row.event,
    sourceId: row.sourceId,
    attempts: row.attempts,
    error: row.error,
    lastAttemptAt: new Date(row.lastAttemptAt).toISOString(),
    nextAttemptAt: new Date(row.nextAttemptAt).toISOString(),
    due: new Date(row.nextAttemptAt).getTime() <= now.getTime(),
  }));
}

/** Each closed month read again: its own result, and the trial balance at its end. */
export async function closedPeriodChecks(currency: string): Promise<ClosedPeriodCheck[]> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const periods = (
    await getDb().select().from(fiscalPeriods).where(eq(fiscalPeriods.status, "closed")).orderBy(desc(fiscalPeriods.to)).limit(120)
  ).map(fiscalPeriodRecordOf);
  const out: ClosedPeriodCheck[] = [];
  for (const period of periods) {
    const fromDay = businessDay(new Date(period.from), period.timezone);
    const lastDay = monthDays(period.label).last;
    const [asOf, activity] = await Promise.all([
      trialBalance(ALL_BRANCHES, { asOf: lastDay }),
      trialBalance(ALL_BRANCHES, { from: fromDay, asOf: lastDay }),
    ]);
    const income = q(activity.rows.filter((row) => row.type === "income").reduce((sum, row) => sum + row.balance, 0));
    const expenses = q(activity.rows.filter((row) => row.type === "expense").reduce((sum, row) => sum + row.balance, 0));
    const now = { income, expenses, net: q(income - expenses), totalDebit: asOf.totals.debit, totalCredit: asOf.totals.credit };
    const snapshot = {
      income: period.snapshot.income,
      expenses: period.snapshot.expenses,
      net: period.snapshot.net,
      totalDebit: period.snapshot.totalDebit,
      totalCredit: period.snapshot.totalCredit,
    };
    const was = new Map(period.snapshot.accounts.map((row) => [String(row.accountId), row]));
    const is = new Map(asOf.rows.map((row) => [row.accountId, row]));
    const accounts: ClosedPeriodCheck["accounts"] = [];
    for (const id of new Set([...was.keys(), ...is.keys()])) {
      const before = was.get(id)?.balance ?? 0;
      const after = is.get(id)?.balance ?? 0;
      if (q(before - after) !== 0) {
        accounts.push({ accountId: id, code: is.get(id)?.code ?? was.get(id)?.code ?? "?", name: is.get(id)?.name ?? was.get(id)?.name ?? "?", snapshot: before, now: after });
      }
    }
    const pending = period.snapshotPending === true;
    const matches =
      !pending &&
      accounts.length === 0 &&
      (["income", "expenses", "net", "totalDebit", "totalCredit"] as const).every((field) => q(snapshot[field] - now[field]) === 0);
    out.push({ label: period.label, from: fromDay, to: lastDay, snapshot, now, accounts: accounts.slice(0, 10), matches, ...(pending ? { pending } : {}) });
  }
  return out;
}

/** Balances that cannot be true (main-app's `findLedgerAnomalies`), worst first. */
function impossibleBalances(rows: Awaited<ReturnType<typeof trialBalance>>["rows"]): ReliabilityIssue[] {
  const issues: ReliabilityIssue[] = [];
  for (const row of rows) {
    if (row.balance >= 0) continue;
    const money = row.subtype === "cash" || row.subtype === "bank";
    const stock = row.subtype === "inventory";
    // Payables, tax and what customers hold: below zero, more was paid out than was ever owed.
    const owed = row.type === "liability" && ["payable", "tax", "customer_balance"].includes(row.subtype);
    if (!money && !stock && !owed) continue;
    issues.push({
      kind: "negativeBalance",
      severity: "warning",
      account: { id: row.accountId, code: row.code, name: row.name, systemKey: row.systemKey },
      amount: row.balance,
      detail: money
        ? "A cash or bank account holds less than nothing"
        : stock
          ? "Inventory is below zero: stock sold that was never booked in"
          : "A liability is below zero: more was paid or given back than was owed",
      repair: "review",
    });
  }
  return issues.sort((a, b) => (a.amount ?? 0) - (b.amount ?? 0));
}

/** Every control account against the records it stands for (also the nightly job's alarm). */
export async function controlRows(currency: string): Promise<ControlCheckRow[]> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const out: ControlCheckRow[] = [];
  for (const [key, { account, check }] of controlChecks) {
    try {
      const result = await check();
      const difference = q(result.books - result.subLedger);
      out.push({ key, ...result, books: q(result.books), subLedger: q(result.subLedger), difference, matches: difference === 0 });
    } catch (error) {
      out.push({ key, account, books: 0, subLedger: 0, difference: 0, matches: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return out;
}

/** The reconcile's dry run as findings. */
function documentIssues(report: ReconcileReport): ReliabilityIssue[] {
  const issues: ReliabilityIssue[] = [];
  for (const [kind, entry] of Object.entries(report.kinds)) {
    const rebuild = `pnpm accounting:reconcile --rebuild --kind=${kind}`;
    for (const missing of entry.missingKeys) {
      issues.push({ kind: "missing", severity: "error", source: kind, sourceId: missing.sourceId, key: missing.key, detail: "The rules post this journal and the books do not have it", repair: "replay", command: `pnpm accounting:reconcile --kind=${kind}` });
    }
    if (entry.missing > entry.missingKeys.length) {
      issues.push({ kind: "missing", severity: "error", source: kind, detail: `${entry.missing - entry.missingKeys.length} more missing`, repair: "replay", command: `pnpm accounting:reconcile --kind=${kind}` });
    }
    for (const mismatch of entry.mismatched) {
      issues.push({ kind: "mismatched", severity: "error", source: kind, key: mismatch.key, journal: { number: mismatch.journal }, detail: "The journal on the books differs from what the rules post now", repair: "rebuild", command: rebuild });
    }
    for (const unwanted of entry.unwanted) {
      issues.push({ kind: "mismatched", severity: "error", source: kind, sourceId: unwanted.sourceId, key: unwanted.key, journal: { number: unwanted.journal }, detail: "The document no longer posts this journal", repair: "rebuild", command: rebuild });
    }
    for (const failure of entry.failed) {
      issues.push({ kind: "planFailed", severity: "error", source: kind, sourceId: failure.sourceId, detail: failure.error, repair: "review" });
    }
  }
  return issues;
}

export interface ReliabilityOptions {
  /** Run the documents check (every document through the rules). */
  documents?: boolean;
  budgetMs?: number;
  now?: Date;
}

export async function reliabilityReport(options: ReliabilityOptions = {}): Promise<ReliabilityReport> {
  const now = options.now ?? new Date();
  const { currency } = await accountingContext();
  const [tb, journalTotal, recoveries, unbalanced, reversals, orphans, foreign, closed, controls, caches, jobs] = await Promise.all([
    trialBalance(ALL_BRANCHES),
    getDb()
      .select({ total: count() })
      .from(journals)
      .then(([row]) => row?.total ?? 0),
    recoveryRows(now),
    unbalancedJournals(),
    crookedReversals(),
    orphanJournals(),
    foreignCurrencyJournals(currency),
    closedPeriodChecks(currency),
    controlRows(currency),
    reconcileBalanceCaches({ dryRun: true }),
    booksJobs(now),
  ]);
  const issues: ReliabilityIssue[] = [];
  if (!tb.balanced) {
    issues.push({ kind: "unbalanced", severity: "error", amount: quantizeToCurrency(tb.totals.debit - tb.totals.credit, currency), detail: "The trial balance does not balance", repair: "review" });
  }
  issues.push(...unbalanced, ...reversals, ...orphans, ...foreign);
  for (const row of recoveries) {
    issues.push({
      kind: "recovery",
      severity: row.attempts > 3 ? "error" : "warning",
      source: row.event,
      sourceId: row.sourceId,
      key: row.key,
      detail: row.error,
      repair: "replay",
      command: "pnpm accounting:reconcile",
    });
  }
  for (const period of closed.filter((entry) => !entry.matches)) {
    issues.push(
      period.pending
        ? { kind: "closedPeriod", severity: "error", key: period.label, detail: `${period.label}'s close has not recorded its figures: unless it is being closed right now, reopen it and close it again`, repair: "review" }
        : { kind: "closedPeriod", severity: "error", key: period.label, amount: quantizeToCurrency(period.now.net - period.snapshot.net, currency), detail: `${period.label} no longer reads what its close recorded`, repair: "review" },
    );
  }
  issues.push(...impossibleBalances(tb.rows));
  for (const control of controls.filter((entry) => !entry.matches)) {
    issues.push({
      kind: "control",
      severity: "error",
      key: control.key,
      account: { systemKey: control.account },
      amount: control.difference,
      detail: control.error ?? `The books hold ${control.books}, the records add up to ${control.subLedger}`,
      repair: "review",
    });
  }

  for (const [party, cache] of [["customer", caches.customers], ["supplier", caches.suppliers]] as const) {
    for (const drift of cache.drift.slice(0, LIST_LIMIT)) {
      issues.push({
        kind: "balanceCache",
        severity: "warning",
        source: party,
        sourceId: drift.id,
        amount: quantizeToCurrency(drift.cached - drift.truth, currency),
        detail: `${drift.name}: kept ${drift.cached}, the documents add up to ${drift.truth}`,
        repair: "replay",
        command: "pnpm accounting:reconcile",
      });
    }
  }
  // Points, not money: no amount, the difference in the detail.
  for (const drift of caches.loyalty.drift.slice(0, LIST_LIMIT)) {
    issues.push({
      kind: "balanceCache",
      severity: "warning",
      source: "loyalty",
      sourceId: drift.id,
      detail: `${drift.name}: kept ${drift.cached} loyalty points, the points history adds up to ${drift.truth}`,
      repair: "replay",
      command: "pnpm accounting:reconcile",
    });
  }
  // CRM P9, P10: the lifetime points and a customer's purchase figures, rebuilt by the same reconcile.
  for (const drift of caches.lifetime.drift.slice(0, LIST_LIMIT)) {
    issues.push({
      kind: "balanceCache",
      severity: "warning",
      source: "loyalty",
      sourceId: drift.id,
      detail: `${drift.name}: kept ${drift.cached} lifetime points, the points earned add up to ${drift.truth}`,
      repair: "replay",
      command: "pnpm accounting:reconcile",
    });
  }
  for (const drift of caches.customerStats.drift.slice(0, LIST_LIMIT)) {
    issues.push({
      kind: "balanceCache",
      severity: "warning",
      source: "customer",
      sourceId: drift.customerId,
      detail: `${drift.name}: the purchase figures kept for ${drift.branch} differ from the sales there`,
      repair: "replay",
      command: "pnpm accounting:reconcile",
    });
  }

  let documents: ReliabilityReport["documents"] = { ran: false, stoppedEarly: false, checked: {} };
  if (options.documents) {
    const report = await reconcileAccounting({ dryRun: true, budgetMs: options.budgetMs });
    documents = {
      ran: true,
      stoppedEarly: report.stoppedEarly,
      checked: Object.fromEntries(Object.entries(report.kinds).map(([kind, entry]) => [kind, entry.scanned])),
    };
    issues.push(...documentIssues(report));
  }

  const counts: ReliabilityReport["counts"] = {};
  for (const issue of issues) counts[issue.kind] = (counts[issue.kind] ?? 0) + 1;
  return {
    rulesVersion: RELIABILITY_RULES_VERSION,
    generatedAt: now.toISOString(),
    currency,
    trialBalance: { debit: tb.totals.debit, credit: tb.totals.credit, balanced: tb.balanced },
    journals: journalTotal,
    documents,
    recoveries,
    closedPeriods: closed,
    controls,
    jobs,
    issues,
    counts,
  };
}

/** The health of the jobs the books lean on (lib/cron/health.ts), as the screen shows it. */
async function booksJobs(now: Date): Promise<ReliabilityJob[]> {
  const wanted = new Set<string>(BOOKS_JOBS);
  return (await getCronJobsHealth(now.getTime()))
    .filter((entry) => wanted.has(entry.job))
    .map((entry) => ({
      job: entry.job,
      description: entry.description,
      lastRunAt: entry.lastRunAt,
      stale: entry.stale,
      failing: entry.failing,
      consecutiveFailures: entry.consecutiveFailures,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
    }));
}

/**
 * Posts what one document or recovery row is missing, now (the screen's
 * "Post now"). The event's planner posts only journals not on the books, so
 * this is safe to repeat; a recovery row that posts is removed.
 */
export async function retryPosting(
  input: { key: string } | { event: string; sourceId: string },
  { audit }: { audit?: AuditContext } = {},
): Promise<{ posted: number }> {
  let event: string;
  let sourceId: string;
  let recoveryKey: string | null = null;
  if ("key" in input) {
    const [found] = await getDb().select().from(accountingRecoveries).where(eq(accountingRecoveries.key, input.key)).limit(1);
    const row: AccountingRecoveryRecord | null = found ? accountingRecoveryRecordOf(found) : null;
    if (!row) return { posted: 0 };
    event = row.event;
    sourceId = row.sourceId;
    recoveryKey = row.key;
  } else {
    event = input.event;
    sourceId = input.sourceId;
  }
  let outcomes: EventOutcome[];
  try {
    outcomes = await replayAccountingEvent(event, sourceId);
  } catch (error) {
    // Still not posting: its row says so (attempts, last error, next try), and a
    // document's missing journal tried by hand now waits there too.
    await recordRecovery(event, sourceId, error);
    const message = error instanceof Error ? error.message : String(error);
    throw new ConflictError(`It still does not post: ${message.slice(0, 300)}`);
  }
  if (recoveryKey) await getDb().delete(accountingRecoveries).where(eq(accountingRecoveries.key, recoveryKey));
  const posted = outcomes.filter((outcome) => outcome.status === "posted" || outcome.status === "reversed");
  // A journal posted by a person's "Post now" is theirs in the audit log, as one typed by hand is.
  if (audit) {
    for (const outcome of posted) {
      if (outcome.journalId) await auditCreate(audit, "journal", outcome.journalId, { kind: "post_now", event, sourceId, status: outcome.status }, outcome.key);
    }
  }
  return { posted: posted.length };
}
