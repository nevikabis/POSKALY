import "server-only";

import { and, asc, gt, inArray, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import {
  customerReceipts,
  customerWriteOffs,
  employeeAdvanceRecoveries,
  employeeAdvances,
  expenses,
  fixedAssets,
  fundTransfers,
  giftCardTransactions,
  goodsReceipts,
  journals,
  ledgerAccounts,
  loanRepayments,
  loans,
  loyaltyTransactions,
  openingBalances,
  openingDues,
  ownerMoney,
  payRunPayments,
  payRuns,
  payrollLiabilityPayments,
  purchaseReturns,
  registerCashEvents,
  registerSessions,
  saleReturns,
  sales,
  stockAdjustments,
  stockMovements,
  storeCreditTransactions,
  supplierBills,
  supplierPayments,
  taxSettlements,
} from "@/lib/pg/schema";
import { resolveAccountRefs } from "@/lib/accounting/accounts";
import { idOf, instantBetween } from "@/lib/accounting/books-db";
import { normalizeLines } from "@/lib/accounting/journal-lines";
import { escapeRegex, journalChain, postJournal, reversedAmong, reverseJournal } from "@/lib/accounting/journal";
import { findJournals, type JournalRecord } from "@/lib/accounting/journal-record";
import { dayEnd, dayStart, isDay } from "@/lib/dates/business-time";
import { accountingContext } from "@/lib/accounting/accounting-context";
import {
  applyEventPlan,
  drainAccountingRecoveries,
  planAccountingEvent,
  postingContext,
  type EventPlan,
} from "@/lib/accounting/post-events";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import { ALL_BRANCHES, trialBalance } from "@/lib/accounting/trial-balance";
import { TRUE_UP_MOVEMENT_FILTER } from "@/lib/accounting/stock-trueup";

/**
 * The reconcile (`pnpm accounting:reconcile`): replays the documents through
 * the same planners the live posts use (post-events.ts), so anything a
 * `post…Safely` missed is posted now, and nothing is posted twice (every
 * journal's key comes from its document).
 *
 * - **dry run**: plans only, and reports what is missing and what differs.
 * - **default**: drains the recovery rows that are due, then posts what is
 *   missing; a journal on the books that differs from what the rules say
 *   now is reported, never changed.
 * - **rebuild** (one kind at a time): a journal that differs is reversed
 *   (dated with itself) and the rules' journal posted under `<key>:r<n>`.
 *   Nothing is ever deleted; a second run finds them equal and does nothing.
 *   A voided sale (planned reversal) is left alone.
 *
 * G3 extends the report (reliability checks); G2 registers its documents
 * with `registerReconcileSource`.
 *
 * G3: a dry run and a rebuild also look for **unwanted** journals: live
 * journals under a document's key (`<kind>:<id>…`) that its rules no longer
 * post (a zero sale posted before the rule said "nothing"). A dry run lists
 * them; a rebuild reverses them (the "drop" of a rebuild: nothing is ever
 * deleted). The report names each missing journal (`missingKeys`), so the
 * reliability screen can say which document lacks one.
 */

export interface ReconcileSource {
  /** The accounting event its documents replay through. */
  event: string;
  /** Document ids, oldest first, after `after` (an `_id`), within the window. */
  scan(options: { from?: Date | null; to?: Date | null; after?: string | null; limit: number }): Promise<string[]>;
  /**
   * The key every journal of one document starts with (G3's unwanted check).
   * Default `<kind>:<sourceId>`, which is how `journalKey` names them.
   */
  keyPrefix?: (sourceId: string) => string;
}

const sources = new Map<string, ReconcileSource>();

export function registerReconcileSource(kind: string, source: ReconcileSource): void {
  sources.set(kind, source);
}

export function reconcileKinds(): string[] {
  return [...sources.keys()];
}

/** A table the scanners read: its id and the columns they filter on. */
type Scanned = { _id: PgColumn };

/** A scanner over one table, by id, the window on a date column. */
function tableScanner<T extends Scanned>(table: T, event: string, dateColumn: AnyColumn | null, filter?: SQL): ReconcileSource {
  return {
    event,
    async scan({ from, to, after, limit }) {
      const rows = await getDb()
        .select({ _id: table._id })
        .from(table as never)
        .where(and(filter, dateColumn ? instantBetween(dateColumn, from, to) : undefined, after ? gt(table._id, idOf(after)) : undefined))
        .orderBy(asc(table._id))
        .limit(limit);
      return rows.map((row) => String(row._id));
    },
  };
}

registerReconcileSource("sale", tableScanner(sales, "sale", sales.soldAt));
registerReconcileSource("sale_return", tableScanner(saleReturns, "sale_return", saleReturns.returnedAt));
// Rows with no sale or return behind them (adjustments by hand); the others post with their document.
registerReconcileSource(
  "loyalty",
  tableScanner(loyaltyTransactions, "loyalty", loyaltyTransactions.at, and(isNull(loyaltyTransactions.saleId), isNull(loyaltyTransactions.returnId))),
);
// A card voided by hand, (R6) one issued from the back office and (R7) breakage; an imported card posts with its batch.
registerReconcileSource(
  "gift_card",
  tableScanner(
    giftCardTransactions,
    "gift_card",
    giftCardTransactions.at,
    and(
      isNull(giftCardTransactions.saleId),
      isNull(giftCardTransactions.returnId),
      or(inArray(giftCardTransactions.kind, ["void", "expire"]), and(sql`${giftCardTransactions.kind} = 'issue'`, sql`${giftCardTransactions.source} = 'backoffice'`)),
    ),
  ),
);
// R6: an import batch of gift cards, by the batch id in its rows' keys (`import:<batchId>:<row>`).
registerReconcileSource("gift_card_import", {
  event: "gift_card_import",
  async scan({ from, to, after, limit }) {
    const rows = await getDb()
      .selectDistinct({ key: giftCardTransactions.key })
      .from(giftCardTransactions)
      .where(and(sql`${giftCardTransactions.kind} = 'issue'`, sql`${giftCardTransactions.source} = 'import'`, instantBetween(giftCardTransactions.at, from, to)));
    const batches = [...new Set(rows.map((row) => row.key.split(":")[1]).filter((key): key is string => Boolean(key)))].sort();
    return batches.filter((batchId) => !after || batchId > after).slice(0, limit);
  },
});
registerReconcileSource(
  "store_credit",
  tableScanner(
    storeCreditTransactions,
    "store_credit",
    storeCreditTransactions.createdAt,
    or(
      sql`(${storeCreditTransactions.type} = 'issue' and ${storeCreditTransactions.source} in ('goodwill', 'opening_balance'))`,
      sql`(${storeCreditTransactions.type} = 'redeem' and ${storeCreditTransactions.source} = 'adjustment')`,
      sql`${storeCreditTransactions.type} = 'expire'`,
    ),
  ),
);
registerReconcileSource("goods_receipt", tableScanner(goodsReceipts, "goods_receipt", goodsReceipts.receivedAt));
registerReconcileSource("supplier_bill", tableScanner(supplierBills, "supplier_bill", supplierBills.billDate));
registerReconcileSource("purchase_return", tableScanner(purchaseReturns, "purchase_return", purchaseReturns.returnedAt));
registerReconcileSource(
  "stock_adjustment",
  tableScanner(stockAdjustments, "stock_adjustment", stockAdjustments.appliedAt, sql`${stockAdjustments.status} = 'applied'`),
);
registerReconcileSource("register_close", tableScanner(registerSessions, "register_close", registerSessions.closedAt, sql`${registerSessions.status} = 'closed'`));

registerReconcileSource("register_cash_event", {
  event: "register_cash_event",
  async scan({ from, to, after, limit }) {
    const db = getDb();
    // `after` is "<sessionId>:<requestId>": resume after that session.
    const sessions = await db
      .select({ _id: registerSessions._id })
      .from(registerSessions)
      .where(
        and(
          sql`exists (select 1 from ${registerCashEvents} where ${registerCashEvents.registerSessionId} = ${registerSessions._id} and ${registerCashEvents.kind} in ('in', 'out'))`,
          instantBetween(registerSessions.openedAt, from, to),
          after ? gt(registerSessions._id, idOf(after.split(":")[0]!)) : undefined,
        ),
      )
      .orderBy(asc(registerSessions._id))
      .limit(limit);
    if (sessions.length === 0) return [];
    const events = await db
      .select({ sessionId: registerCashEvents.registerSessionId, requestId: registerCashEvents.requestId })
      .from(registerCashEvents)
      .where(and(inArray(registerCashEvents.registerSessionId, sessions.map((session) => session._id)), inArray(registerCashEvents.kind, ["in", "out"])))
      .orderBy(asc(registerCashEvents.registerSessionId), asc(registerCashEvents.position));
    return events.map((event) => `${event.sessionId}:${event.requestId}`);
  },
});

// G2: receipts, supplier payments, expenses, fund transfers, opening balances (a reversed one
// plans the reversal of what it posted; an expense, its live revision and payment).
registerReconcileSource("customer_receipt", tableScanner(customerReceipts, "customer_receipt", customerReceipts.receivedAt));
registerReconcileSource("supplier_payment", tableScanner(supplierPayments, "supplier_payment", supplierPayments.paidAt));
registerReconcileSource("expense", tableScanner(expenses, "expense", expenses.date));
registerReconcileSource("fund_transfer", tableScanner(fundTransfers, "fund_transfer", fundTransfers.transferredAt));
registerReconcileSource("opening_balance", tableScanner(openingBalances, "opening_balance", openingBalances.date));
registerReconcileSource("opening_due", tableScanner(openingDues, "opening_due", openingDues.date));
// Money review gap 1: a customer's dues written off (an undone one plans its reversal).
registerReconcileSource("customer_write_off", tableScanner(customerWriteOffs, "customer_write_off", customerWriteOffs.writtenOffAt));
// 2026-10-19: every fixed asset, whenever it was bought: a month's depreciation is due on assets of any age,
// so a month's close check (a window on that month) must still see them.
registerReconcileSource("fixed_asset", tableScanner(fixedAssets, "fixed_asset", null));
// Money review gap 16: the owner's money, and a loan by anything on it in the window (received, a repayment,
// a reversal of either), since a loan's repayments fall in later months than the loan.
registerReconcileSource("owner_money", tableScanner(ownerMoney, "owner_money", ownerMoney.movedAt));
// G15: a tax period settled.
registerReconcileSource("tax_settlement", tableScanner(taxSettlements, "tax_settlement", taxSettlements.paidAt));
registerReconcileSource("loan", {
  event: "loan",
  async scan({ from, to, after, limit }) {
    const windowed = from || to;
    const repaymentInWindow = sql`exists (select 1 from ${loanRepayments} where ${loanRepayments.loanId} = ${loans._id} and (${instantBetween(loanRepayments.paidAt, from, to)} or ${instantBetween(loanRepayments.reversedAt, from, to)}))`;
    const rows = await getDb()
      .select({ _id: loans._id })
      .from(loans)
      .where(
        and(
          windowed ? or(instantBetween(loans.receivedAt, from, to), instantBetween(loans.reversedAt, from, to), repaymentInWindow) : undefined,
          after ? gt(loans._id, idOf(after)) : undefined,
        ),
      )
      .orderBy(asc(loans._id))
      .limit(limit);
    return rows.map((row) => row._id);
  },
});

// HRM W1-D: an advance by anything on it in the window (given, a repayment or a write-off, a reversal of
// any), since its recoveries fall in later months than the advance. Its days are compared a day wider on
// each side (a window is instants, an advance a business day): a replay posts nothing twice.
const dayWithin = (column: AnyColumn, from?: Date | null, to?: Date | null) =>
  and(
    from ? sql`${column} >= ${new Date(from.getTime() - 86_400_000).toISOString().slice(0, 10)}` : undefined,
    to ? sql`${column} <= ${new Date(to.getTime() + 86_400_000).toISOString().slice(0, 10)}` : undefined,
  );
registerReconcileSource("employee_advance", {
  event: "employee_advance",
  async scan({ from, to, after, limit }) {
    const windowed = from || to;
    const recoveryInWindow = () =>
      sql`exists (select 1 from ${employeeAdvanceRecoveries} where ${employeeAdvanceRecoveries.advanceId} = ${employeeAdvances._id} and (${or(dayWithin(employeeAdvanceRecoveries.day, from, to), instantBetween(employeeAdvanceRecoveries.reversedAt, from, to))}))`;
    const rows = await getDb()
      .select({ _id: employeeAdvances._id })
      .from(employeeAdvances)
      .where(
        and(
          windowed ? or(dayWithin(employeeAdvances.day, from, to), instantBetween(employeeAdvances.reversedAt, from, to), recoveryInWindow()) : undefined,
          after ? gt(employeeAdvances._id, idOf(after)) : undefined,
        ),
      )
      .orderBy(asc(employeeAdvances._id))
      .limit(limit);
    return rows.map((row) => row._id);
  },
});

// HRM W2-B: a pay run by its period's last day, its approval or its void; a payment (of a person's pay, or of
// the payroll deductions) by its day or its reversal. A draft is scanned too: its plan posts nothing.
registerReconcileSource("pay_run", {
  event: "pay_run",
  async scan({ from, to, after, limit }) {
    const rows = await getDb()
      .select({ _id: payRuns._id })
      .from(payRuns)
      .where(
        and(
          from || to ? or(dayWithin(payRuns.periodEnd, from, to), instantBetween(payRuns.approvedAt, from, to), instantBetween(payRuns.voidedAt, from, to)) : undefined,
          after ? gt(payRuns._id, idOf(after)) : undefined,
        ),
      )
      .orderBy(asc(payRuns._id))
      .limit(limit);
    return rows.map((row) => row._id);
  },
});
for (const [kind, table] of [
  ["pay_run_payment", payRunPayments],
  ["payroll_liability_payment", payrollLiabilityPayments],
] as const) {
  registerReconcileSource(kind, {
    event: kind,
    async scan({ from, to, after, limit }) {
      const rows = await getDb()
        .select({ _id: table._id })
        .from(table)
        .where(
          and(
            from || to ? or(dayWithin(table.day, from, to), instantBetween(table.reversedAt, from, to)) : undefined,
            after ? gt(table._id, idOf(after)) : undefined,
          ),
        )
        .orderBy(asc(table._id))
        .limit(limit);
      return rows.map((row) => row._id);
    },
  });
}

registerReconcileSource("opening_stock", {
  event: "opening_stock",
  async scan({ after, limit }) {
    const rows = await getDb().selectDistinct({ key: stockMovements.key }).from(stockMovements).where(sql`${stockMovements.kind} = 'opening'`);
    const imports = [...new Set(rows.map((row) => row.key.split(":")[1]).filter((key): key is string => Boolean(key)))].sort();
    return imports.filter((key) => !after || key > after).slice(0, limit);
  },
});

// G3 (owner, 2026-10-12): every arrival that found its level below zero, whichever document
// brought it (its event plans the same journal; the key keeps it to one).
registerReconcileSource("stock_trueup", {
  ...tableScanner(stockMovements, "stock_trueup", stockMovements.at, TRUE_UP_MOVEMENT_FILTER),
  keyPrefix: (movementId) => `stock_trueup:${movementId}`,
});

// ---------------------------------------------------------------------------

/**
 * A journal's lines as a comparable set: account, side, amount, branch, party. Every cash or
 * bank account reads as one: the money landed where Settings → Accounting pointed at the
 * time, and pointing it elsewhere since is not a difference to rebuild (that would move past
 * receipts to an account they never reached).
 */
function signature(
  lines: Array<{ accountId: string; debit: number; credit: number; locationId?: string | null; partyId?: string | null }>,
  money: ReadonlySet<string>,
): string {
  return lines
    .map((entry) => `${money.has(entry.accountId) ? "money" : entry.accountId}|${entry.debit}|${entry.credit}|${entry.locationId ?? ""}|${entry.partyId ?? ""}`)
    .sort()
    .join("\n");
}

/** The ids of every cash and bank account (the ones a mapping chooses between). */
async function moneyAccountIds(): Promise<Set<string>> {
  const rows = await getDb().select({ _id: ledgerAccounts._id }).from(ledgerAccounts).where(inArray(ledgerAccounts.subtype, ["cash", "bank"]));
  return new Set(rows.map((row) => row._id));
}

async function draftSignature(draft: JournalDraft, ctx: PostingContext, money: ReadonlySet<string>): Promise<string> {
  const lines = normalizeLines(draft.lines, ctx.currency);
  const accounts = await resolveAccountRefs(lines.map((entry) => entry.account));
  return signature(
    lines.map((entry, index) => ({
      accountId: accounts[index]!.id,
      debit: entry.debit,
      credit: entry.credit,
      locationId: entry.locationId ? String(entry.locationId) : null,
      partyId: entry.partyId ? String(entry.partyId) : null,
    })),
    money,
  );
}

function journalSignature(journal: JournalRecord, money: ReadonlySet<string>): string {
  return signature(
    // The inter-branch lines are derived from the others (journal-lines.ts interBranchLines): a rule never names them,
    // and a journal posted before them is not a difference to rebuild.
    journal.lines.filter((entry) => entry.systemKey !== "inter_branch").map((entry) => ({
      accountId: String(entry.accountId),
      debit: entry.debit,
      credit: entry.credit,
      locationId: entry.locationId ? String(entry.locationId) : null,
      partyId: entry.partyId ? String(entry.partyId) : null,
    })),
    money,
  );
}

export interface KindReport {
  scanned: number;
  /** Journals the rules want that were not on the books (posted now unless a dry run). */
  missing: number;
  posted: number;
  /** Journals on the books that differ from what the rules say now. */
  mismatched: Array<{ key: string; journal: string }>;
  rebuilt: number;
  failed: Array<{ sourceId: string; error: string }>;
  /** G3: the journals counted in `missing`, by document (at most MAX_LISTED of them). */
  missingKeys: Array<{ sourceId: string; key: string }>;
  /** G3: live journals under a document's key that its rules no longer post (dry run and rebuild only). */
  unwanted: Array<{ sourceId: string; key: string; journal: string }>;
  /** G3: unwanted journals a rebuild reversed. */
  dropped: number;
}

/** Entries a report lists per kind (the counts stay whole). */
const MAX_LISTED = 500;

/** Where each kind's journals live when it is not `<kind>:<id>` (G1's register keys). */
const KEY_PREFIXES: Record<string, (sourceId: string) => string> = {
  register_close: (sessionId) => `register_session:${sessionId}:close`,
  register_cash_event: (id) => {
    const [sessionId, requestId] = id.split(":");
    return `register_session:${sessionId}:cash:${requestId}`;
  },
};

function keyPrefixOf(kind: string, source: ReconcileSource, sourceId: string): string {
  return source.keyPrefix?.(sourceId) ?? KEY_PREFIXES[kind]?.(sourceId) ?? `${kind}:${sourceId}`;
}

const rootKey = (key: string) => key.replace(/:r\d+$/, "");

/** The live journals under a document's key prefix: originals and rebuilds, never reversals. */
async function liveJournalsUnder(prefix: string): Promise<JournalRecord[]> {
  const rows = await findJournals(
    and(
      or(sql`${journals.key} = ${prefix}`, sql`${journals.key} like ${`${escapeLikeText(prefix)}:%`}`),
      sql`${journals.key} ~ ${`^${escapeRegex(prefix)}($|:)`}`,
      isNull(journals.reversalOf),
    ),
  );
  if (rows.length === 0) return rows;
  const reversed = await reversedAmong(rows.map((row) => row._id));
  return rows.filter((row) => !reversed.has(row._id));
}

/** `text` with LIKE's wildcards taken literally. */
function escapeLikeText(text: string): string {
  return text.replace(/[\\%_]/g, (char) => "\\" + char);
}

export interface ReconcileReport {
  dryRun: boolean;
  rebuild: boolean;
  recoveries: { tried: number; recovered: number; failed: Array<{ key: string; error: string }> } | null;
  kinds: Record<string, KindReport>;
  trialBalance: { debit: number; credit: number; balanced: boolean };
  stoppedEarly: boolean;
}

export interface ReconcileOptions {
  dryRun?: boolean;
  /** Reverse and re-post journals that differ (needs exactly one kind). */
  rebuild?: boolean;
  kinds?: string[];
  from?: Date | null;
  to?: Date | null;
  /** The window as business days ("YYYY-MM-DD", the business timezone), for the script. */
  fromDay?: string | null;
  toDay?: string | null;
  /** Documents per scan. */
  batch?: number;
  /** Stop after this long; a rerun picks up (posting is idempotent). */
  budgetMs?: number;
  onProgress?: (kind: string, scanned: number) => void;
}

async function reconcileDocument(
  plan: EventPlan,
  ctx: PostingContext,
  report: KindReport,
  options: { dryRun: boolean; rebuild: boolean; money: ReadonlySet<string>; sourceId: string; prefix: string },
): Promise<void> {
  const reversedKeys = new Set((plan.reversals ?? []).map((reversal) => reversal.ofKey));
  const planned = new Set<string>(reversedKeys);
  for (const draft of plan.journals) if (draft) planned.add(draft.key);
  const toApply: EventPlan = { journals: [], reversals: plan.reversals };
  for (const draft of plan.journals) {
    if (!draft) continue;
    const { chain, live } = await journalChain(draft.key);
    if (chain.length === 0) {
      report.missing += 1;
      if (report.missingKeys.length < MAX_LISTED) report.missingKeys.push({ sourceId: options.sourceId, key: draft.key });
      toApply.journals.push(draft);
      continue;
    }
    if (reversedKeys.has(draft.key)) continue; // a voided sale: posted and reversed is right
    const want = await draftSignature(draft, ctx, options.money);
    const current = live.length === 1 ? live[0]! : null;
    if (current && journalSignature(current, options.money) === want) continue;
    report.mismatched.push({ key: draft.key, journal: current?.number ?? chain[chain.length - 1]!.number });
    if (!options.rebuild || options.dryRun || live.length > 1) continue;
    if (current) {
      await reverseJournal(current._id, {
        date: current.originalDate ?? current.date,
        memo: `Rebuilt by the reconcile: reversal of ${current.number}`,
      });
    }
    const result = await postJournal({ ...draft, key: `${draft.key}:r${chain.length}`, memo: `${draft.memo ?? ""} (rebuilt)`.trim() });
    if (result.status === "posted") report.rebuilt += 1;
  }
  for (const reversal of plan.reversals ?? []) {
    // A voided document's journals are all reversed: a live one (the original, or a rebuild
    // that replaced it) is a reversal still to post. A missing original is counted above.
    const { live } = await journalChain(reversal.ofKey);
    report.missing += live.length;
    for (const journal of live) {
      if (report.missingKeys.length < MAX_LISTED) report.missingKeys.push({ sourceId: options.sourceId, key: `reversal:${journal.key}` });
    }
  }
  if (options.dryRun || options.rebuild) {
    for (const journal of await liveJournalsUnder(options.prefix)) {
      // A key the plan names as it is belongs, whatever its ending; only then is a `:r<n>` read as a rebuild of its root.
      if (planned.has(journal.key) || planned.has(rootKey(journal.key))) continue;
      if (report.unwanted.length < MAX_LISTED) report.unwanted.push({ sourceId: options.sourceId, key: journal.key, journal: journal.number });
      if (!options.rebuild || options.dryRun) continue;
      const result = await reverseJournal(journal._id, {
        date: journal.originalDate ?? journal.date,
        memo: `Rebuilt by the reconcile: ${journal.number} is no longer posted by its document`,
      });
      if (result.status === "posted") report.dropped += 1;
    }
  }
  if (options.dryRun) return;
  const outcomes = await applyEventPlan(toApply);
  report.posted += outcomes.filter((outcome) => outcome.status === "posted" || outcome.status === "reversed").length;
}

export async function reconcileAccounting(options: ReconcileOptions = {}): Promise<ReconcileReport> {
  const dryRun = options.dryRun === true;
  const rebuild = options.rebuild === true;
  const kinds = options.kinds?.length ? options.kinds : reconcileKinds();
  const unknown = kinds.filter((kind) => !sources.has(kind));
  if (unknown.length) throw new Error(`Unknown kind: ${unknown.join(", ")} (known: ${reconcileKinds().join(", ")})`);
  if (rebuild && kinds.length !== 1) throw new Error("--rebuild takes exactly one --kind");
  const started = Date.now();
  const budget = options.budgetMs ?? Number.POSITIVE_INFINITY;
  const batch = Math.max(1, options.batch ?? 200);

  const recoveries = dryRun ? null : await drainAccountingRecoveries();
  const ctx = await postingContext();
  const money = await moneyAccountIds();
  const { timezone } = await accountingContext();
  const from = options.fromDay && isDay(options.fromDay) ? dayStart(options.fromDay, timezone) : (options.from ?? null);
  const to = options.toDay && isDay(options.toDay) ? dayEnd(options.toDay, timezone) : (options.to ?? null);
  const report: ReconcileReport = { dryRun, rebuild, recoveries, kinds: {}, trialBalance: { debit: 0, credit: 0, balanced: true }, stoppedEarly: false };

  outer: for (const kind of kinds) {
    const source = sources.get(kind)!;
    const kindReport: KindReport = { scanned: 0, missing: 0, posted: 0, mismatched: [], rebuilt: 0, failed: [], missingKeys: [], unwanted: [], dropped: 0 };
    report.kinds[kind] = kindReport;
    let after: string | null = null;
    for (;;) {
      const ids = await source.scan({ from, to, after, limit: batch });
      if (ids.length === 0) break;
      for (const sourceId of ids) {
        if (Date.now() - started > budget) {
          report.stoppedEarly = true;
          break outer;
        }
        kindReport.scanned += 1;
        try {
          const plan = await planAccountingEvent(source.event, sourceId, ctx);
          await reconcileDocument(plan, ctx, kindReport, { dryRun, rebuild, money, sourceId, prefix: keyPrefixOf(kind, source, sourceId) });
        } catch (error) {
          kindReport.failed.push({ sourceId, error: error instanceof Error ? error.message : String(error) });
        }
      }
      options.onProgress?.(kind, kindReport.scanned);
      after = ids[ids.length - 1]!;
      if (ids.length < batch) break;
    }
  }

  const tb = await trialBalance(ALL_BRANCHES);
  report.trialBalance = { debit: tb.totals.debit, credit: tb.totals.credit, balanced: tb.balanced };
  return report;
}
