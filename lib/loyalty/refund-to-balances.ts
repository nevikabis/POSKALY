import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { giftCardRefundable, refundGiftCardForReturn } from "@/lib/gift-cards/gift-cards";
import { idOrNull, readerOf, requireTx } from "@/lib/gift-cards/gift-card-store";
import { quantizeToCurrency } from "@/lib/intl/money";
import { loyaltyRefundable, restoreRedeemedForReturn } from "@/lib/loyalty/loyalty";
import { pointsWorthAtMost, valueOfPoints } from "@/lib/loyalty/loyalty-rules";
import { storeCreditTransactions } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { refundToStoreCredit } from "@/lib/store-credit/refund-to-credit";
import { noncashTradeInTenders } from "../trade-ins/trade-in-refunds";
import { issueStoreCreditForReturn, restoredCreditExpiry } from "@/lib/store-credit/till";

/**
 * Balances first (owner, 2026-10-12): a return of a sale paid partly with
 * points, a gift card or store credit gives that part back where it came
 * from — the points to the customer, the money to the card, the credit to the
 * account — before anything goes out by the method the cashier picked. Points
 * and card value never come back as cash. Store credit follows main-app's
 * credit-first rule (M3's `splitRefundCreditFirst`) the same way.
 *
 * T1's `returnSale` takes the due off first (credit first), then asks
 * `planBalanceRefund` how much of what is left goes back to the balances, in
 * the sale's tender order, each up to what earlier returns have not already
 * given back; `restoreBalancesForReturn` does it inside the return's
 * transaction (its `tx`). A gift card that has been voided since cannot take
 * money back: its share falls to the cashier's method. One that has expired
 * since takes it all the same, never as cash (R5, G6), and lasts Settings →
 * Gift cards → `refundExtensionDays` from the return; a blocked one takes it
 * and stays blocked.
 */

export type BalanceKind = "store_credit" | "gift_card" | "loyalty";
const BALANCE_KINDS: readonly BalanceKind[] = ["store_credit", "gift_card", "loyalty"];

/** An id as a caller has it: a string, or a value that writes one with `toHexString()`. */
export type BalanceIdLike = string | { toHexString(): string };

/** A sale as the balance refund reads it: lib/sales's record, by shape. */
export interface BalanceSale {
  _id: BalanceIdLike;
  currency: string;
  tenders: ReadonlyArray<{ method: string; amount: number; meta?: Record<string, unknown> | null }>;
}

/**
 * How the balance refund joins the return's unit of work: its `tx`. A refund
 * with something to give back needs it (lib/gift-cards/gift-card-store.ts
 * `requireTx`); the reads run on the pool without one.
 */
export interface BalanceRefundOptions {
  tx?: Tx | null;
  tradeInCredit?: boolean;
}

/** What went back where, as the return stores it (`refund.balances`, `sale_return_balance_refunds`). */
export interface BalanceRefund {
  method: BalanceKind;
  amount: number;
  /** loyalty: the points given back. */
  points?: number;
  /** gift_card: the card and what it holds after. */
  cardNumber?: string;
  balanceAfter?: number;
  /** The L1 / M3 row that gave it back. */
  transactionId?: string;
}

export interface BalanceShare {
  /** The tender's position on the sale. */
  index: number;
  method: BalanceKind;
  amount: number;
  /** loyalty: the rate the points were spent at — a share is whole points. */
  valuePerPoint?: number;
  tradeIn?: true;
}

/** What a `store_credit` tender can still give back: nothing once the sale's void gave it back. */
async function storeCreditRefundable(sale: BalanceSale, index: number, executor: Executor): Promise<number> {
  const tender = sale.tenders[index];
  const saleId = idOrNull(sale._id);
  if (!tender || !saleId) return 0;
  const back = await executor
    .select({ amount: storeCreditTransactions.amount, idempotencyKey: storeCreditTransactions.idempotencyKey })
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.saleId, saleId),
        eq(storeCreditTransactions.type, "issue"),
        eq(storeCreditTransactions.source, "sale_reversal"),
        sql`${storeCreditTransactions.idempotencyKey} ~ ${`^(return:.*|void:${saleId}):tender:${index}$`}`,
      ),
    );
  if (back.some((row) => row.idempotencyKey.startsWith("void:"))) return 0;
  return quantizeToCurrency(Math.max(0, tender.amount - back.reduce((sum, row) => sum + row.amount, 0)), sale.currency);
}

/** The unrefunded part of this noncash tender, tracked separately from restored credit. */
async function tradeInCreditLeft(sale: BalanceSale, index: number, executor: Executor): Promise<number> {
  const [back] = await executor.select({ total: sql<number>`coalesce(sum(${storeCreditTransactions.amount}), 0)`.mapWith(Number) })
    .from(storeCreditTransactions)
    .where(and(
      eq(storeCreditTransactions.saleId, String(sale._id)),
      eq(storeCreditTransactions.type, "issue"),
      eq(storeCreditTransactions.source, "return_refund"),
      sql`${storeCreditTransactions.idempotencyKey} like ${`return:%:trade-in:${index}`}`,
    ));
  return quantizeToCurrency(Math.max(0, (sale.tenders[index]?.amount ?? 0) - (back?.total ?? 0)), sale.currency);
}

/** What each balance tender of a sale can still take back, in tender order. */
export async function balanceRefundShares(sale: BalanceSale, options: BalanceRefundOptions = {}): Promise<BalanceShare[]> {
  const executor = readerOf(options);
  const shares: BalanceShare[] = [];
  for (const [index, tender] of sale.tenders.entries()) {
    const method = tender.method as BalanceKind;
    if (!BALANCE_KINDS.includes(method)) continue;
    if (method === "loyalty") {
      const { amount, valuePerPoint } = await loyaltyRefundable(sale._id, index, options);
      if (amount > 0) shares.push({ index, method, amount, valuePerPoint });
      continue;
    }
    const amount = method === "gift_card" ? await giftCardRefundable(sale._id, index, options) : await storeCreditRefundable(sale, index, executor);
    if (amount > 0) shares.push({ index, method, amount });
  }
  if (options.tradeInCredit) {
    for (const index of await noncashTradeInTenders(sale, executor)) {
      const amount = await tradeInCreditLeft(sale, index, executor);
      if (amount > 0) shares.push({ index, method: "store_credit", amount, tradeIn: true });
    }
  }
  return shares;
}

/** How `refundable` (the refund after the due came off) splits onto the balances first. */
export function allocateBalanceRefund(shares: readonly BalanceShare[], refundable: number, currency: string): BalanceShare[] {
  let left = quantizeToCurrency(Math.max(0, refundable), currency);
  const plan: BalanceShare[] = [];
  for (const share of shares) {
    if (left <= 0) break;
    let amount = quantizeToCurrency(Math.min(share.amount, left), currency);
    // Points come back whole: what is under one point's value goes by the cashier's method.
    if (share.method === "loyalty" && share.valuePerPoint) {
      amount = valueOfPoints(pointsWorthAtMost(amount, share.valuePerPoint, currency), share.valuePerPoint, currency);
    }
    if (amount > 0) plan.push({ ...share, amount });
    left = quantizeToCurrency(left - amount, currency);
  }
  return plan;
}

export async function planBalanceRefund(sale: BalanceSale, refundable: number, options: BalanceRefundOptions = {}): Promise<BalanceShare[]> {
  if (!(refundable > 0)) return [];
  return allocateBalanceRefund(await balanceRefundShares(sale, options), refundable, sale.currency);
}

/**
 * Give the planned shares back, inside the return's transaction. Returns
 * what went where, as the return stores it (`refund.balances`).
 */
export async function restoreBalancesForReturn(
  params: {
    sale: BalanceSale & { number: string; locationId: BalanceIdLike; customerId?: BalanceIdLike | null };
    saleReturn: { _id: BalanceIdLike; number: string };
    plan: readonly BalanceShare[];
    actor?: { id: string; name?: string } | null;
    now?: Date;
  } & BalanceRefundOptions,
): Promise<BalanceRefund[]> {
  const { sale, saleReturn } = params;
  const out: BalanceRefund[] = [];
  if (params.plan.length === 0) return out;
  const tx = requireTx(params);
  for (const share of params.plan) {
    if (share.tradeIn && sale.customerId) {
      const amount = Math.min(share.amount, await tradeInCreditLeft(sale, share.index, tx));
      if (!(amount > 0)) continue;
      const lot = await issueStoreCreditForReturn({
        customerId: sale.customerId,
        amount,
        saleId: sale._id,
        returnId: saleReturn._id,
        locationId: sale.locationId,
        reason: `Trade-in credit for return ${saleReturn.number} of ${sale.number}`,
        actor: params.actor,
        idempotencyKey: `return:${String(saleReturn._id)}:trade-in:${share.index}`,
        currency: sale.currency,
        tx,
        now: params.now,
      });
      out.push({ method: "store_credit", amount: lot.amount, transactionId: lot.id });
    } else if (share.method === "loyalty") {
      const row = await restoreRedeemedForReturn({ sale, index: share.index, saleReturn, amount: share.amount, tx, actor: params.actor, now: params.now });
      if (row) out.push({ method: "loyalty", amount: row.value, points: row.points, transactionId: row.id });
    } else if (share.method === "gift_card") {
      const row = await refundGiftCardForReturn({ sale, index: share.index, saleReturn, amount: share.amount, tx, actor: params.actor, now: params.now });
      if (row) out.push({ method: "gift_card", amount: row.amount, cardNumber: row.cardNumber, balanceAfter: row.balanceAfter, transactionId: row.id });
    } else if (sale.customerId) {
      // Re-read inside the transaction: a return that raced this one may have taken it back already.
      const amount = Math.min(share.amount, await storeCreditRefundable(sale, share.index, tx));
      if (!(amount > 0)) continue;
      const lot = await refundToStoreCredit({
        customerId: sale.customerId,
        amount,
        saleId: sale._id,
        returnId: saleReturn._id,
        locationId: sale.locationId,
        restore: true,
        expiresAt: await restoredCreditExpiry(`sale:${String(sale._id)}:tender:${share.index}`, tx, params.now),
        reason: `Return ${saleReturn.number} of ${sale.number}`,
        actor: params.actor ? { id: params.actor.id, name: params.actor.name } : null,
        idempotencyKey: `return:${String(saleReturn._id)}:tender:${share.index}`,
        currency: sale.currency,
        tx,
      });
      // accounting: store_credit_issue (source sale_reversal on a return: Dr sales_returns' refund side / Cr store_credit_payable)
      // G1: the return's journal carries it (refund.balances): posts nothing by itself.
      out.push({ method: "store_credit", amount: lot.amount, transactionId: lot.id });
    }
  }
  return out;
}
