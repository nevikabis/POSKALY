import "server-only";

import { after } from "next/server";
import { and, asc, eq, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  accountingRecoveries,
  expenses,
  fixedAssets,
  fundTransfers,
  journals,
  ledgerAccounts,
  loans,
  loyaltyTransactions,
  openingBalances,
  openingDues,
  ownerMoney,
  stockAdjustments,
  stockMovements,
  taxSettlements,
} from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalSide } from "@/lib/accounting/account-types";
import { accountingContext, accountingContextOf } from "@/lib/accounting/accounting-context";
import { idOrNull } from "@/lib/accounting/books-db";
import {
  expenseRecordOf,
  fixedAssetRecordOf,
  fundTransferRecordOf,
  loanRecordsOf,
  openingBalanceRecordOf,
  openingDueRecordOf,
  ownerMoneyRecordOf,
} from "@/lib/accounting/books-records";
import { journalChain, postJournal, reverseJournal, reversedAmong, type PostJournalResult } from "@/lib/accounting/journal";
import { journalKey } from "@/lib/accounting/journal-lines";
import * as rules from "@/lib/accounting/postings";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import {
  giftCardImportRows,
  keyStartsWith,
  loyaltyRowsWhere,
  movementsWhere,
  readCustomerReceipt,
  readCustomerWriteOff,
  readGiftCardTransaction,
  readGoodsReceipt,
  readLoyaltyTransaction,
  readPurchaseReturn,
  readRegisterSession,
  readSale,
  readSaleReturn,
  readStockAdjustment,
  readStoreCreditTransaction,
  readSupplierBill,
  readSupplierPayment,
  readTransfer,
  stockAdjustmentsWhere,
  stockCountAdjustmentId,
} from "@/lib/accounting/posting-sources";
import { stockTrueUpDrafts } from "@/lib/accounting/stock-trueup";
import { acquisitionJournal, depreciationJournals, disposalJournal } from "@/lib/accounting/fixed-asset-postings";
import { loanPlan, ownerMoneyPlan } from "@/lib/accounting/owner-loan-postings";
import { advancePlan, payRunPaymentPlan, payRunPlan, payrollLiabilityPaymentPlan } from "@/lib/accounting/payroll-postings";
import { advanceRecordById } from "@/lib/hr/advance-records";
import { liabilityPaymentRecordById, payRunPaymentRecordById, payRunRecordById } from "@/lib/hr/pay-run-records";
import { taxSettlementPlan, taxSettlementRecordOf } from "@/lib/accounting/tax-settlement-postings";
import { businessMonth, dayStart, monthDays } from "@/lib/dates/business-time";
import { shiftMonth } from "@/lib/accounting/depreciation";

/**
 * Posting from the operational documents (D-E20, PLAN §3.4).
 *
 * **Posting never gates an operational write.** Every `post…Safely` runs
 * AFTER the document's transaction committed, catches everything, logs it
 * and leaves an `accounting_recoveries` row; it never throws, so a sale, a
 * receipt or a count exists whether or not its journal could be written.
 * In a request the work goes to `after()` (never a floating promise, which a
 * runtime may drop once the response is sent); elsewhere it is awaited, so
 * a test or a script reads the journals right after the call.
 *
 * **Events, not calls.** Each event names a planner: from a document id to
 * the journals that document should have (and, for a void, the reversals),
 * computed by the pure rules in postings.ts. The live post and the reconcile
 * (`replayAccountingEvent`, `planAccountingEvent`) run the same planner, and
 * every journal's key comes from the document, so a replay posts nothing
 * twice.
 *
 * **One document, its whole state.** The `sale` event posts the sale, every
 * balance collected on it, its reversal once voided, and the loyalty rows
 * the sale wrote (inside its transaction, so they post here, after it). A
 * return posts its journal and the loyalty rows it wrote. Calling an event
 * again after a later change (a balance, a void) posts only what is new.
 *
 * **Adding an event** (G2, G3): `registerAccountingEvent("customer_receipt",
 * async (id, ctx) => ({ journals: [rules.customerReceiptJournals(await load(id), ctx)] }))`
 * from your module, a `post<Event>Safely` that calls `postEventSafely`, and
 * a scanner for it in lib/accounting/reconcile.ts (`registerReconcileSource`).
 */

export interface EventPlan {
  /** Journals the document should have, in the order to post them. */
  journals: Array<JournalDraft | null>;
  /**
   * Journals (by key) the document has undone since: posted as their reversals,
   * dated `date`, or with the original's own date when none is given (a
   * correction: the period it belonged to is restated).
   */
  reversals?: Array<{ ofKey: string; date?: Date | null; memo: string }>;
}

export type EventPlanner = (sourceId: string, ctx: PostingContext) => Promise<EventPlan>;

const planners = new Map<string, EventPlanner>();

/** Registers (or replaces) the planner of an event. */
export function registerAccountingEvent(event: string, planner: EventPlanner): void {
  planners.set(event, planner);
}

/**
 * Adds journals to an event's plan (G3's stock true-ups): the event's own
 * planner runs first, then `extra`; both post with the document.
 */
export function extendAccountingEvent(event: string, extra: (sourceId: string, ctx: PostingContext) => Promise<JournalDraft[]>): void {
  const planner = planners.get(event);
  if (!planner) throw new Error(`No accounting event "${event}" to extend`);
  planners.set(event, async (sourceId, ctx) => {
    const plan = await planner(sourceId, ctx);
    return { ...plan, journals: [...plan.journals, ...(await extra(sourceId, ctx))] };
  });
}

export function accountingEvents(): string[] {
  return [...planners.keys()];
}

/** The posting context: the currency and the accounts Settings → Accounting maps. */
export async function postingContext(): Promise<PostingContext> {
  const settings = await getSettingsLean();
  return {
    currency: accountingContextOf(settings).currency,
    accounts: rules.postingAccountsFrom((settings as { accounting?: unknown }).accounting),
  };
}

export async function planAccountingEvent(event: string, sourceId: string, ctx?: PostingContext): Promise<EventPlan> {
  const planner = planners.get(event);
  if (!planner) throw new Error(`No accounting event "${event}"`);
  return planner(String(sourceId), ctx ?? (await postingContext()));
}

export interface EventOutcome {
  key: string;
  status: PostJournalResult["status"] | "reversed" | "already_reversed";
  journalId?: string;
}

/**
 * Posts what a plan says is missing. One journal that cannot post does not stop the others
 * (a sale whose own journal fails still posts its balances and its loyalty rows); the errors
 * are thrown together at the end, so the event lands in a recovery row.
 */
export async function applyEventPlan(plan: EventPlan): Promise<EventOutcome[]> {
  const outcomes: EventOutcome[] = [];
  const errors: string[] = [];
  for (const draft of plan.journals) {
    if (!draft) continue;
    try {
      const result = await postJournal(draft);
      outcomes.push({ key: draft.key, status: result.status, ...(result.status !== "empty" ? { journalId: result.journal._id } : {}) });
    } catch (error) {
      errors.push(`${draft.key}: ${failureOf(error)}`);
    }
  }
  for (const reversal of plan.reversals ?? []) {
    try {
      // The live journal of the key: the original, or the rebuild that replaced it.
      for (const journal of (await journalChain(reversal.ofKey)).live) {
        const result = await reverseJournal(journal._id, { ...(reversal.date ? { date: reversal.date } : {}), memo: reversal.memo });
        outcomes.push({
          key: journalKey("reversal", journal.key),
          status: result.status === "posted" ? "reversed" : "already_reversed",
          ...(result.status !== "empty" ? { journalId: result.journal._id } : {}),
        });
      }
    } catch (error) {
      errors.push(`reversal of ${reversal.ofKey}: ${failureOf(error)}`);
    }
  }
  if (errors.length > 0) throw new Error(errors.join("; ").slice(0, 1900));
  return outcomes;
}

/**
 * What went wrong, as a recovery row and the reconcile say it. A failed
 * query's own message is its SQL; the database's reason (what MongoDB's
 * message said) is its cause, so that goes first.
 */
function failureOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.cause.message} (${error.message})` : error.message;
}

/** Plans and posts an event; throws (the reconcile and the recovery drain use it). */
export async function replayAccountingEvent(event: string, sourceId: string, ctx?: PostingContext): Promise<EventOutcome[]> {
  return applyEventPlan(await planAccountingEvent(event, sourceId, ctx));
}

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 24 * 60 * 60_000;

/** Leaves (or bumps) the recovery row of an event that did not post. Never throws. */
export async function recordRecovery(event: string, sourceId: string, error: unknown): Promise<void> {
  try {
    const now = new Date();
    const key = `${event}:${sourceId}`;
    const db = getDb();
    const [existing] = await db.select({ attempts: accountingRecoveries.attempts }).from(accountingRecoveries).where(eq(accountingRecoveries.key, key)).limit(1);
    const attempts = (existing?.attempts ?? 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1));
    const fields = {
      event,
      sourceId: String(sourceId).slice(0, 240),
      error: String(error instanceof Error ? `${error.name}: ${error.message}` : error).slice(0, 2000),
      lastAttemptAt: now,
      nextAttemptAt: new Date(now.getTime() + wait),
    };
    await db
      .insert(accountingRecoveries)
      .values({ key, ...fields, attempts: 1 })
      .onConflictDoUpdate({
        target: accountingRecoveries.key,
        set: { ...fields, attempts: sql`${accountingRecoveries.attempts} + 1`, updatedAt: now },
      });
  } catch (recordError) {
    console.error("Accounting: could not record a failed posting", event, sourceId, recordError);
  }
}

/**
 * Posts an event's journals and swallows every failure (logged, and a
 * recovery row for the reconcile). Call it after the document committed.
 *
 * Inside a request it runs after the response is sent (`after()`): a till's
 * sale does not wait the half-dozen round trips its journals take, and the
 * server keeps the work alive (a bare floating promise may be dropped).
 * Outside a request (scripts, tests, the cron) it runs in place, so a caller
 * reads the journals as soon as this returns.
 */
export async function postEventSafely(event: string, sourceId: unknown): Promise<void> {
  if (sourceId === null || sourceId === undefined || sourceId === "") return;
  const id = String(sourceId);
  const task = async () => {
    try {
      await replayAccountingEvent(event, id);
    } catch (error) {
      console.error(`Accounting: could not post ${event}`, id, error);
      await recordRecovery(event, id, error);
    }
  };
  if (deferredAfterResponse(task)) return;
  await task();
}

/** Hands the work to `after()`; false outside a request scope (it throws there). */
function deferredAfterResponse(task: () => Promise<void>): boolean {
  try {
    after(task);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tries the recovery rows that are due, oldest first; deletes each one that
 * posts. Returns what happened. The reconcile script runs it first.
 */
export async function drainAccountingRecoveries({ limit = 200, now = new Date() }: { limit?: number; now?: Date } = {}): Promise<{
  tried: number;
  recovered: number;
  failed: Array<{ key: string; error: string }>;
}> {
  const due = await getDb()
    .select({ key: accountingRecoveries.key, event: accountingRecoveries.event, sourceId: accountingRecoveries.sourceId })
    .from(accountingRecoveries)
    .where(lte(accountingRecoveries.nextAttemptAt, now))
    .orderBy(asc(accountingRecoveries.nextAttemptAt), asc(accountingRecoveries._id))
    .limit(limit);
  const failed: Array<{ key: string; error: string }> = [];
  let recovered = 0;
  for (const row of due) {
    try {
      await replayAccountingEvent(row.event, row.sourceId);
      await getDb().delete(accountingRecoveries).where(eq(accountingRecoveries.key, row.key));
      recovered += 1;
    } catch (error) {
      await recordRecovery(row.event, row.sourceId, error);
      failed.push({ key: row.key, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { tried: due.length, recovered, failed };
}

// ---------------------------------------------------------------------------
// The events of I1, P1, T1, L1 (and M3's store credit)
// ---------------------------------------------------------------------------

/** One row of an accounting table by id, as its record; null when there is none. */
async function recordById<T extends typeof expenses | typeof fundTransfers | typeof openingBalances | typeof openingDues | typeof fixedAssets | typeof ownerMoney, R>(
  table: T,
  id: string,
  recordOf: (row: T["$inferSelect"]) => R,
): Promise<R | null> {
  const rowId = idOrNull(id);
  if (!rowId) return null;
  const [row] = await getDb()
    .select()
    .from(table as typeof expenses)
    .where(eq((table as typeof expenses)._id, rowId))
    .limit(1);
  return row ? recordOf(row as T["$inferSelect"]) : null;
}

/**
 * What the stock ledger moved each sale line out at, by line id (movement keys are
 * `<stockKey>:<line id>`): its unit cost, or null when the branch's cost was unknown. A line
 * absent from the map moved no stock. Empty when the sale moved nothing.
 */
async function saleStockCostsOf(sale: { stockKey?: string | null }): Promise<Map<string, number | null>> {
  const costs = new Map<string, number | null>();
  if (!sale.stockKey) return costs;
  const prefix = `${sale.stockKey}:`;
  const moved = await getDb()
    .select({ key: stockMovements.key, unitCost: stockMovements.unitCost })
    .from(stockMovements)
    .where(and(keyStartsWith(prefix), eq(stockMovements.kind, "sale")));
  for (const movement of moved) {
    const cost = movement.unitCost === null ? null : Number(movement.unitCost);
    costs.set(movement.key.slice(prefix.length), typeof cost === "number" && Number.isFinite(cost) ? cost : null);
  }
  return costs;
}

async function loyaltyRowsOf(where: SQL, ctx: PostingContext): Promise<JournalDraft[]> {
  const rows = await loyaltyRowsWhere(where);
  return rows.map((row) => rules.loyaltyJournal(row, ctx)).filter((draft): draft is JournalDraft => Boolean(draft));
}

registerAccountingEvent("sale", async (id, ctx) => {
  const sale = await readSale(id);
  if (!sale) return { journals: [] };
  const sold = rules.saleJournal(sale, ctx, { stockCosts: await saleStockCostsOf(sale) });
  const balances = rules.balanceCollectionJournals(sale, ctx);
  const voided = sale.status === "voided" && sale.voidedAt;
  const own = [sold, ...balances].filter((draft): draft is JournalDraft => Boolean(draft));
  return {
    journals: [...own, ...(await loyaltyRowsOf(and(eq(loyaltyTransactions.saleId, sale._id), isNull(loyaltyTransactions.returnId))!, ctx))],
    reversals: voided
      ? own.map((draft) => ({
          ofKey: draft.key,
          date: new Date(sale.voidedAt!),
          memo: `Void of ${sale.number}${sale.voidReason ? `: ${sale.voidReason}` : ""}`,
        }))
      : [],
  };
});

registerAccountingEvent("sale_return", async (id, ctx) => {
  const saleReturn = await readSaleReturn(id);
  if (!saleReturn) return { journals: [] };
  const sale = await readSale(saleReturn.saleId);
  if (!sale) throw new Error(`Return ${saleReturn.number}: its sale is missing`);
  return {
    journals: [
      rules.saleReturnJournal(saleReturn, sale, ctx, { soldCosts: await saleStockCostsOf(sale) }),
      ...(await loyaltyRowsOf(eq(loyaltyTransactions.returnId, saleReturn._id), ctx)),
      // Q1: exchange credit no sale spent, settled by hand later.
      ...(saleReturn.exchangeSettlements ?? []).map((settlement) => {
        const customerId = saleReturn.customerId ?? sale.customerId;
        return rules.exchangeSettlementJournal(saleReturn, settlement, customerId ? String(customerId) : null, ctx);
      }),
    ],
  };
});

registerAccountingEvent("loyalty", async (id, ctx) => {
  const row = await readLoyaltyTransaction(id);
  return { journals: row ? [rules.loyaltyJournal(row, ctx)] : [] };
});

registerAccountingEvent("gift_card", async (id, ctx) => {
  const found = await readGiftCardTransaction(id);
  if (!found) return { journals: [] };
  return { journals: [rules.giftCardJournal(found.txn, found.card ?? {}, ctx)] };
});

/** R6: one import batch of gift cards, by its id (`import:<batchId>:<row>` on each issue row). */
registerAccountingEvent("gift_card_import", async (batchId, ctx) => {
  return { journals: [rules.giftCardImportJournal(batchId, await giftCardImportRows(batchId), ctx)] };
});

registerAccountingEvent("store_credit", async (id, ctx) => {
  const txn = await readStoreCreditTransaction(id);
  return { journals: txn ? [rules.storeCreditJournal(txn, ctx)] : [] };
});

registerAccountingEvent("goods_receipt", async (id, ctx) => {
  const grn = await readGoodsReceipt(id);
  // A reversed receipt keeps its journal and gets its reversal (at what its units were worth in stock as they left).
  return { journals: grn ? [rules.goodsReceiptJournal(grn, ctx), rules.goodsReceiptReversalJournal(grn, ctx)] : [] };
});

registerAccountingEvent("supplier_bill", async (id, ctx) => {
  const bill = await readSupplierBill(id);
  if (!bill) return { journals: [] };
  const journals = [rules.supplierBillJournal(bill, ctx)];
  // A void bill keeps its journal and gets its mirror, dated when it was voided.
  const voided = { status: bill.status === "void" ? "reversed" : "posted", reversedAt: bill.voidedAt, updatedAt: bill.updatedAt, reversalReason: bill.voidReason };
  return { journals, reversals: reversalsOf(journals, voided, `bill ${bill.number}`) };
});

registerAccountingEvent("purchase_return", async (id, ctx) => {
  const ret = await readPurchaseReturn(id);
  if (!ret) return { journals: [] };
  // The debit note, its credit taken off bills at other branches later, and what the supplier paid back.
  return {
    journals: [
      rules.purchaseReturnJournal(ret, ctx),
      ...rules.purchaseReturnCreditJournals(ret, ctx),
      ...ret.refunds.map((refund) => rules.supplierRefundJournal(ret, refund, "return", ctx)),
    ],
  };
});

registerAccountingEvent("stock_adjustment", async (id, ctx) => {
  const adjustment = await readStockAdjustment(id);
  return { journals: adjustment ? [rules.stockAdjustmentJournal(adjustment, ctx)] : [] };
});

registerAccountingEvent("stock_count", async (id, ctx) => {
  const adjustmentId = await stockCountAdjustmentId(id);
  if (!adjustmentId) return { journals: [] };
  const adjustment = await readStockAdjustment(adjustmentId);
  return { journals: adjustment ? [rules.stockAdjustmentJournal(adjustment, ctx)] : [] };
});

// A shipped transfer moves the stock's value branch to branch (gap 6); a cancel in transit reverses it.
// Its receipt's rejected units are adjustments.
registerAccountingEvent("transfer", async (id, ctx) => {
  const transferId = idOrNull(id);
  if (!transferId) return { journals: [] };
  const [transfer, rejected] = await Promise.all([
    readTransfer(transferId),
    stockAdjustmentsWhere(and(eq(stockAdjustments.sourceKind, "transfer"), eq(stockAdjustments.sourceId, transferId), eq(stockAdjustments.status, "applied"))!),
  ]);
  const shipped = transfer ? rules.transferJournal(transfer, ctx) : null;
  const cancelled = transfer?.status === "cancelled" && shipped;
  return {
    journals: [shipped, ...rejected.map((adjustment) => rules.stockAdjustmentJournal(adjustment, ctx))],
    reversals: cancelled
      ? [{ ofKey: shipped.key, date: new Date(transfer.cancelledAt ?? transfer.shippedAt!), memo: `Transfer ${transfer.number} cancelled in transit` }]
      : [],
  };
});

/** Opening stock, by the import's key (`opening:<importKey>:<slice>:<ref>` on each movement). */
registerAccountingEvent("opening_stock", async (importKey, ctx) => {
  const movements = await movementsWhere(and(eq(stockMovements.kind, "opening"), keyStartsWith(`opening:${importKey}:`))!);
  const ref = movements.find((movement) => movement.source?.number)?.source?.number ?? null;
  return { journals: [rules.openingStockJournal(importKey, movements, ctx, ref)] };
});

/** A drawer's cash in or out: `<sessionId>:<requestId>`. */
registerAccountingEvent("register_cash_event", async (id, ctx) => {
  const [sessionId, ...rest] = id.split(":");
  const requestId = rest.join(":");
  const session = await readRegisterSession(sessionId ?? "");
  const event = session?.cashEvents.find((entry) => entry.requestId === requestId);
  return { journals: session && event ? [rules.cashEventJournal(session, event, ctx)] : [] };
});

registerAccountingEvent("register_close", async (id, ctx) => {
  const session = await readRegisterSession(id);
  return { journals: session ? [rules.registerCloseJournal(session, ctx)] : [] };
});

// ---------------------------------------------------------------------------
// G2: receipts, supplier payments, expenses, fund transfers, opening balances
// ---------------------------------------------------------------------------

/** A reversed document's journals, each reversed as of the reversal. */
function reversalsOf(
  drafts: ReadonlyArray<JournalDraft | null>,
  doc: { status?: string | null; reversedAt?: Date | null; updatedAt: Date; reversalReason?: string | null },
  label: string,
): NonNullable<EventPlan["reversals"]> {
  if (doc.status !== "reversed") return [];
  return drafts
    .filter((draft): draft is JournalDraft => Boolean(draft))
    .map((draft) => ({
      ofKey: draft.key,
      date: new Date(doc.reversedAt ?? doc.updatedAt),
      memo: `Reversal of ${label}${doc.reversalReason ? `: ${doc.reversalReason}` : ""}`,
    }));
}

registerAccountingEvent("customer_receipt", async (id, ctx) => {
  const receipt = await readCustomerReceipt(id);
  if (!receipt) return { journals: [] };
  const journals = rules.customerReceiptJournals(receipt, ctx);
  // Money review gap 2: each refund of the advance its own journal, an undone one reversed when it was undone
  // (a receipt is reversed only once every refund of it is undone).
  const refunds = receipt.refunds;
  const refundReversals = refunds
    .filter((refund) => refund.reversedAt)
    .map((refund) => ({
      ofKey: rules.customerAdvanceRefundKey(receipt._id, refund._id),
      date: new Date(refund.reversedAt!),
      memo: `Refund of the advance of ${receipt.number} undone${refund.reversalReason ? `: ${refund.reversalReason}` : ""}`,
    }));
  return {
    journals: [...journals, ...refunds.map((refund) => rules.customerAdvanceRefundJournal(receipt, refund, ctx))],
    reversals: [...reversalsOf(journals, receipt, `receipt ${receipt.number}`), ...refundReversals],
  };
});

/** Money review gap 1: a customer's dues written off, and the reversal once undone. */
registerAccountingEvent("customer_write_off", async (id, ctx) => {
  const writeOff = await readCustomerWriteOff(id);
  if (!writeOff) return { journals: [] };
  const journals = [rules.customerWriteOffJournal(writeOff, ctx)];
  return { journals, reversals: reversalsOf(journals, writeOff, "write-off") };
});

registerAccountingEvent("supplier_payment", async (id, ctx) => {
  const payment = await readSupplierPayment(id);
  if (!payment) return { journals: [] };
  const journals = rules.supplierPaymentJournals(payment, ctx);
  // What the supplier paid back of the advance (a payment with a refund is never reversed).
  const refunds = payment.refunds.map((refund) => rules.supplierRefundJournal(payment, refund, "advance", ctx));
  return { journals: [...journals, ...refunds], reversals: reversalsOf(journals, payment, `payment ${payment.number}`) };
});

/**
 * An expense: its current revision and, once paid later, its current
 * settlement. Every revision an edit superseded and every payment undone is
 * reversed with its own date (the period it belonged to is restated, as
 * main-app's correction did); a voided expense has everything reversed.
 */
registerAccountingEvent("expense", async (id, ctx) => {
  const expense = await recordById(expenses, id, expenseRecordOf);
  if (!expense) return { journals: [] };
  const active = expense.status === "active";
  const reversals: NonNullable<EventPlan["reversals"]> = [];
  for (let revision = 0; revision < expense.revision; revision += 1) {
    reversals.push({ ofKey: rules.expenseRevisionKey(expense._id, revision), memo: `Correction of ${expense.number}` });
  }
  for (let sequence = 1; sequence <= (expense.settlementSequence ?? 0); sequence += 1) {
    if (active && expense.settlement?.sequence === sequence) continue;
    reversals.push({ ofKey: rules.expenseSettlementKey(expense._id, sequence), memo: `Payment of ${expense.number} undone` });
  }
  if (!active) {
    reversals.push({
      ofKey: rules.expenseRevisionKey(expense._id, expense.revision),
      memo: `Void of ${expense.number}${expense.voidReason ? `: ${expense.voidReason}` : ""}`,
    });
  }
  return {
    journals: active ? [rules.expenseJournal(expense, ctx), rules.expenseSettlementJournal(expense, ctx)] : [],
    reversals,
  };
});

registerAccountingEvent("fund_transfer", async (id, ctx) => {
  const transfer = await recordById(fundTransfers, id, fundTransferRecordOf);
  if (!transfer) return { journals: [] };
  const journal = rules.fundTransferJournal(
    {
      id: transfer._id,
      number: transfer.number,
      date: new Date(transfer.transferredAt),
      from: { accountId: transfer.fromAccountId },
      to: { accountId: transfer.toAccountId },
      amount: transfer.amount,
      locationId: transfer.locationId,
      fromLocationId: transfer.fromLocationId,
      toLocationId: transfer.toLocationId,
      memo: `Transfer ${transfer.number}${transfer.note ? `: ${transfer.note}` : ""}`,
    },
    ctx,
  );
  return { journals: [journal], reversals: reversalsOf([journal], transfer, `transfer ${transfer.number}`) };
});

registerAccountingEvent("opening_balance", async (id, ctx) => {
  const opening = await recordById(openingBalances, id, openingBalanceRecordOf);
  if (!opening) return { journals: [] };
  const [account] = await getDb().select({ type: ledgerAccounts.type }).from(ledgerAccounts).where(eq(ledgerAccounts._id, opening.accountId)).limit(1);
  if (!account) throw new Error(`Opening balance ${opening.number}: its account is missing`);
  const journal = rules.openingBalanceJournal(
    {
      id: opening._id,
      date: new Date(opening.date),
      account: { accountId: opening.accountId },
      normalSide: normalSide(account.type),
      amount: opening.amount,
      locationId: opening.locationId,
      accountLocationId: opening.accountLocationId,
      memo: `Opening balance ${opening.number}${opening.note ? `: ${opening.note}` : ""}`,
    },
    ctx,
  );
  // A reversed opening balance was a wrong starting figure, not an event of the day it was found: its
  // reversal takes the opening's own date (as an expense correction does), so no report between the two
  // counts both the wrong figure and the one entered again (owner, 2026-10-15; RV-REL-C L5).
  const reversals = reversalsOf([journal], opening, `opening balance ${opening.number}`).map(({ date: _date, ...reversal }) => reversal);
  return { journals: [journal], reversals };
});

/** An opening due (owner, 2026-10-13): what a customer or supplier balance stood at; reversed only while unpaid. */
registerAccountingEvent("opening_due", async (id, ctx) => {
  const due = await recordById(openingDues, id, openingDueRecordOf);
  if (!due) return { journals: [] };
  const journal = rules.openingDueJournal(due, ctx);
  // Like an opening balance (L5): a reversed opening due corrects a starting figure, so its reversal takes the
  // due's own date (owner, 2026-10-15).
  const reversals = reversalsOf([journal], due, `opening due ${due.number}`).map(({ date: _date, ...reversal }) => reversal);
  return { journals: [journal], reversals };
});

// ---------------------------------------------------------------------------
// G3 (owner, 2026-10-12): oversold stock refilled at another cost is re-costed
// to cost of goods at the arrival (lib/accounting/stock-trueup.ts). Each
// stock-in document's event also plans the true-ups of its movements; the
// reconcile scans the movements as well (`stock_trueup`).
// ---------------------------------------------------------------------------

function withStockTrueUps(event: string, movementsOf: (sourceId: string) => SQL | null | Promise<SQL | null>): void {
  extendAccountingEvent(event, async (sourceId, ctx) => {
    const where = await movementsOf(sourceId);
    return where ? stockTrueUpDrafts(where, ctx) : [];
  });
}

/** The movements a document made, by its id on them and their kind. */
const movementsBy = (sourceId: string, kinds: string[]): SQL =>
  and(eq(stockMovements.sourceId, sourceId), inArray(stockMovements.kind, kinds as Array<(typeof stockMovements.$inferSelect)["kind"]>))!;

const bySource = (kinds: string | string[]) => (sourceId: string) => {
  const id = idOrNull(sourceId);
  return id ? movementsBy(id, Array.isArray(kinds) ? kinds : [kinds]) : null;
};

withStockTrueUps("goods_receipt", bySource("purchase_receipt"));
withStockTrueUps("sale_return", bySource("sale_return"));
// A void puts the sale's units back under the sale's own id.
withStockTrueUps("sale", bySource("sale_return"));
withStockTrueUps("stock_adjustment", bySource(["adjustment", "count"]));
// A count's movements are its adjustment's (source.id = the adjustment), as is its journal.
withStockTrueUps("stock_count", async (countId) => {
  const adjustmentId = await stockCountAdjustmentId(countId);
  return adjustmentId ? movementsBy(adjustmentId, ["adjustment", "count"]) : null;
});
withStockTrueUps("transfer", bySource("transfer_in"));
withStockTrueUps("opening_stock", (importKey) => and(eq(stockMovements.kind, "opening"), keyStartsWith(`opening:${importKey}:`))!);

/** One movement's true-up (the reconcile's `stock_trueup` kind). */
registerAccountingEvent("stock_trueup", async (movementId, ctx) => {
  const id = idOrNull(movementId);
  return { journals: id ? await stockTrueUpDrafts(eq(stockMovements._id, id), ctx) : [] };
});

/**
 * A fixed asset (2026-10-19, lib/accounting/fixed-assets.ts): bought, then
 * written off each month that has ended (dated on the month's last day),
 * then sold or scrapped. The plan grows with the calendar, so the nightly
 * reconcile posts each new month's depreciation once it is over.
 *
 * Undone on their own date (a mistake restates the months it touched, as an
 * opening balance's correction does): every journal of a voided asset, and,
 * once an asset is sold or scrapped dated back, the months written off from
 * that month on.
 */
registerAccountingEvent("fixed_asset", async (id, ctx) => {
  const asset = await recordById(fixedAssets, id, fixedAssetRecordOf);
  if (!asset) return { journals: [] };
  const live = asset.status === "active" ? [] : await liveFixedAssetKeys(asset._id);
  if (asset.status === "voided") {
    const reason = asset.voided?.reason ? `: ${asset.voided.reason}` : "";
    return { journals: [], reversals: live.map((ofKey) => ({ ofKey, memo: `Void of fixed asset ${asset.number}${reason}` })) };
  }
  const { timezone } = await accountingContext();
  // The last month that is over: this month is written off once it ends.
  const throughMonth = shiftMonth(businessMonth(new Date(), timezone), -1);
  const dateOfMonth = (month: string) => dayStart(monthDays(month).last, timezone);
  const disposedMonth = asset.disposal?.day.slice(0, 7) ?? null;
  const depPrefix = `fixed_asset:${String(asset._id)}:dep:`;
  return {
    journals: [
      acquisitionJournal(asset, ctx),
      ...depreciationJournals(asset, ctx, { throughMonth, dateOfMonth }),
      asset.status === "disposed" ? disposalJournal(asset, ctx, { throughMonth }) : null,
    ],
    reversals: disposedMonth
      ? live
          .filter((key) => key.startsWith(depPrefix) && key.slice(depPrefix.length) >= disposedMonth)
          .map((ofKey) => ({ ofKey, memo: `Depreciation after ${asset.number} was sold or scrapped` }))
      : [],
  };
});

/** The keys of an asset's journals still standing: posted (or rebuilt, under the same key) and not reversed. */
async function liveFixedAssetKeys(assetId: string): Promise<string[]> {
  const posted = await getDb()
    .select({ _id: journals._id, key: journals.key })
    .from(journals)
    .where(and(eq(journals.sourceKind, "fixed_asset"), eq(journals.sourceId, assetId), isNull(journals.reversalOf)));
  if (posted.length === 0) return [];
  const reversed = await reversedAmong(posted.map((journal) => journal._id));
  // A rebuild posts `<key>:r<n>`: its chain is the original key's.
  return [...new Set(posted.filter((journal) => !reversed.has(journal._id)).map((journal) => journal.key.replace(/:r\d+$/, "")))];
}

/**
 * Money review gap 16 (lib/accounting/owner-loans.ts, rules in
 * owner-loan-postings.ts): the owner's money put in or taken out, and a loan
 * with every repayment on it. A reversed one keeps its journal and gets the
 * mirror, dated when it was reversed.
 */
registerAccountingEvent("owner_money", async (id, ctx) => {
  const doc = await recordById(ownerMoney, id, ownerMoneyRecordOf);
  return doc ? ownerMoneyPlan(doc, ctx) : { journals: [] };
});

/**
 * G15 (2026-10-26 tax review, lib/accounting/tax-settlements.ts): a tax period
 * settled — its balances cleared against the money account; a reversed one
 * keeps its journal and gets the mirror.
 */
registerAccountingEvent("tax_settlement", async (id, ctx) => {
  const settlementId = idOrNull(id);
  const [row] = settlementId ? await getDb().select().from(taxSettlements).where(eq(taxSettlements._id, settlementId)).limit(1) : [];
  return row ? taxSettlementPlan(taxSettlementRecordOf(row), ctx) : { journals: [] };
});

registerAccountingEvent("loan", async (id, ctx) => {
  const loanId = idOrNull(id);
  const rows = loanId ? await getDb().select().from(loans).where(eq(loans._id, loanId)).limit(1) : [];
  const [loan] = await loanRecordsOf(getDb(), rows);
  return loan ? loanPlan(loan, ctx) : { journals: [] };
});

/**
 * HRM W1-D (lib/hr/advances.ts, rules in payroll-postings.ts): an advance
 * given to an employee with every cash repayment and write-off on it; a
 * reversed one keeps its journal and gets the mirror. Its recoveries from pay
 * runs post with their pay run.
 */
registerAccountingEvent("employee_advance", async (id, ctx) => {
  const { timezone } = await accountingContext();
  const advance = await advanceRecordById(String(id), timezone);
  return advance ? advancePlan(advance, ctx) : { journals: [] };
});

/**
 * HRM W2-B (lib/hr/pay-runs.ts, rules in payroll-postings.ts): an approved pay
 * run, one journal per home branch; once void, their mirrors. A draft posts
 * nothing. Each payment, and each payment of the payroll deductions, posts on
 * its own (reversed: its mirror).
 */
registerAccountingEvent("pay_run", async (id, ctx) => {
  const { timezone } = await accountingContext();
  const run = await payRunRecordById(String(id), timezone);
  return run ? payRunPlan(run, ctx) : { journals: [] };
});

registerAccountingEvent("pay_run_payment", async (id, ctx) => {
  const { timezone } = await accountingContext();
  const payment = await payRunPaymentRecordById(String(id), timezone);
  return payment ? payRunPaymentPlan(payment, ctx) : { journals: [] };
});

registerAccountingEvent("payroll_liability_payment", async (id, ctx) => {
  const { timezone } = await accountingContext();
  const payment = await liabilityPaymentRecordById(String(id), timezone);
  return payment ? payrollLiabilityPaymentPlan(payment, ctx) : { journals: [] };
});

// ---------------------------------------------------------------------------
// The calls the services make, after their commit
// ---------------------------------------------------------------------------

/** A sale rung up, a balance collected on it, or its void: posts whatever of it is not posted yet. */
export const postSaleSafely = (saleId: unknown) => postEventSafely("sale", saleId);
export const postSaleBalanceSafely = postSaleSafely;
export const postSaleVoidSafely = postSaleSafely;
export const postSaleReturnSafely = (returnId: unknown) => postEventSafely("sale_return", returnId);
export const postLoyaltySafely = (rowId: unknown) => postEventSafely("loyalty", rowId);
export const postGiftCardSafely = (transactionId: unknown) => postEventSafely("gift_card", transactionId);
export const postGiftCardImportSafely = (batchId: unknown) => postEventSafely("gift_card_import", batchId);
export const postStoreCreditSafely = (transactionId: unknown) => postEventSafely("store_credit", transactionId);
export const postGoodsReceiptSafely = (receiptId: unknown) => postEventSafely("goods_receipt", receiptId);
export const postSupplierBillSafely = (billId: unknown) => postEventSafely("supplier_bill", billId);
export const postPurchaseReturnSafely = (returnId: unknown) => postEventSafely("purchase_return", returnId);
export const postStockAdjustmentSafely = (adjustmentId: unknown) => postEventSafely("stock_adjustment", adjustmentId);
export const postStockCountSafely = (countId: unknown) => postEventSafely("stock_count", countId);
export const postTransferSafely = (transferId: unknown) => postEventSafely("transfer", transferId);
export const postOpeningStockSafely = (importKey: unknown) => postEventSafely("opening_stock", importKey);
export const postRegisterCashEventSafely = (sessionId: unknown, requestId: string) =>
  postEventSafely("register_cash_event", `${String(sessionId)}:${requestId}`);
export const postRegisterCloseSafely = (sessionId: unknown) => postEventSafely("register_close", sessionId);
/** G2: a receipt taken, its advance applied, or the receipt reversed. */
export const postCustomerReceiptSafely = (receiptId: unknown) => postEventSafely("customer_receipt", receiptId);
/** Money review gap 1: a customer's dues written off, or the write-off undone. */
export const postCustomerWriteOffSafely = (writeOffId: unknown) => postEventSafely("customer_write_off", writeOffId);
/** G2: a supplier payment made, its advance allocated, or the payment reversed. */
export const postSupplierPaymentSafely = (paymentId: unknown) => postEventSafely("supplier_payment", paymentId);
/** G2: an expense entered, corrected, paid, its payment undone, or voided. */
export const postExpenseSafely = (expenseId: unknown) => postEventSafely("expense", expenseId);
export const postFundTransferSafely = (transferId: unknown) => postEventSafely("fund_transfer", transferId);
export const postOpeningBalanceSafely = (openingId: unknown) => postEventSafely("opening_balance", openingId);
/** G2: an opening due entered or reversed. */
export const postOpeningDueSafely = (dueId: unknown) => postEventSafely("opening_due", dueId);
/** A fixed asset entered, sold or scrapped, or voided (its depreciation posts with it, and nightly). */
export const postFixedAssetSafely = (assetId: unknown) => postEventSafely("fixed_asset", assetId);
/** Money review gap 16: the owner's money put in or taken out, or its reversal. */
export const postOwnerMoneySafely = (id: unknown) => postEventSafely("owner_money", id);
/** Money review gap 16: a loan received, a repayment on it, or either reversed. */
export const postLoanSafely = (loanId: unknown) => postEventSafely("loan", loanId);
/** G15: a tax period settled, or its settlement reversed. */
export const postTaxSettlementSafely = (id: unknown) => postEventSafely("tax_settlement", id);
/** HRM: an advance given to an employee, repaid in cash, written off, or any of them reversed. */
export const postEmployeeAdvanceSafely = (advanceId: unknown) => postEventSafely("employee_advance", advanceId);
/** HRM: a pay run approved (one journal per home branch), or voided. */
export const postPayRunSafely = (runId: unknown) => postEventSafely("pay_run", runId);
/** HRM: one person's pay paid, or that payment reversed. */
export const postPayRunPaymentSafely = (paymentId: unknown) => postEventSafely("pay_run_payment", paymentId);
/** HRM: payroll deductions paid out to whom they are owed, or that payment reversed. */
export const postPayrollLiabilityPaymentSafely = (id: unknown) => postEventSafely("payroll_liability_payment", id);

// BT port wave 2: a core deposit's charge, refund or forfeit (posmic auto parts; loaded on first use).
registerAccountingEvent("core_deposit", async (id, ctx) => (await import("@/lib/auto-parts/core-deposits/core-deposit-postings")).coreDepositEventPlan(id, ctx));

// BT port wave 3 (posmic digital goods and wholesale; loaded on first use): a defective code's replacement and money a
// supplier paid back on a digital claim; a credit or debit note and its void; a supplier scheme's accrual, reversal or settlement.
registerAccountingEvent("digital_replacement", async (id, ctx) => (await import("@/lib/digital/digital-postings")).digitalReplacementPlan(id, ctx));
registerAccountingEvent("digital_claim_recovery", async (id, ctx) => (await import("@/lib/digital/digital-postings")).digitalClaimRecoveryPlan(id, ctx));
registerAccountingEvent("wholesale_note", async (id, ctx) => (await import("@/lib/wholesale/notes/note-postings")).wholesaleNotePlan(id, ctx));
registerAccountingEvent("supplier_scheme", async (source, ctx) => (await import("@/lib/wholesale/schemes/scheme-postings")).supplierSchemePlan(source, ctx));
// BT port wave 6: gym deposits (held, refunded, kept), asset maintenance costs, a laundry rider's cash.
registerAccountingEvent("gym_money", async (id, ctx) => (await import("@/lib/gym/money/gym-money-postings")).gymMoneyEventPlan(id, ctx));
registerAccountingEvent("asset_maintenance", async (id, ctx) => (await import("@/lib/asset-maintenance/maintenance-postings")).maintenanceCostPlan(id, ctx));
registerAccountingEvent("laundry_rider_cash", async (id, ctx) => (await import("@/lib/laundry/delivery/rider-cash-postings")).riderCashPlan(id, ctx));
// BT port wave 9: hotel guest money (deposits, payments, room charges), agent commissions, OTA payouts.
registerAccountingEvent("hotel_money", async (id, ctx) => (await import("@/lib/hotel/money/hotel-money-postings")).hotelMoneyEventPlan(id, ctx));
registerAccountingEvent("hotel_agent_commission", async (id, ctx) => (await import("@/lib/hotel/agents/agent-commissions")).agentCommissionPlan(id, ctx));
registerAccountingEvent("hotel_channel_payout", async (id, ctx) => (await import("@/lib/hotel/channels/channel-payouts")).channelPayoutPlan(id, ctx));
