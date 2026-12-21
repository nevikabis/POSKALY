import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * Store credit's pure rules (main-app's R8), shared by the service and its
 * tests: which lot a spend takes first, and money in the currency's steps.
 */

export interface SpendableLot {
  _id: unknown;
  remaining: number;
  expiresAt?: Date | string | null;
  createdAt: Date | string;
}

/** The soonest to expire first; lots that never expire last; then the oldest. */
export function spendOrder<T extends SpendableLot>(lots: readonly T[]): T[] {
  return [...lots].sort((a, b) => {
    const ae = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY;
    const be = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY;
    if (ae !== be) return ae - be;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

/** A positive amount in the currency's steps; anything else is 0. */
export function creditMoney(value: unknown, currency: string): number {
  return quantizeToCurrency(Math.max(0, Number(value) || 0), currency);
}

/**
 * How the lots cover `amount`, soonest-expiring first: what to take from
 * each, and what is left uncovered (0 when they cover it).
 */
export function planSpend<T extends SpendableLot>(
  lots: readonly T[],
  amount: number,
  currency: string,
): { takes: Array<{ lot: T; amount: number }>; uncovered: number } {
  let left = creditMoney(amount, currency);
  const takes: Array<{ lot: T; amount: number }> = [];
  for (const lot of spendOrder(lots)) {
    if (left <= 0) break;
    const take = creditMoney(Math.min(left, Number(lot.remaining) || 0), currency);
    if (!(take > 0)) continue;
    takes.push({ lot, amount: take });
    left = creditMoney(left - take, currency);
  }
  return { takes, uncovered: left };
}

/**
 * How a refund on a sale divides between store credit and the sale's other
 * tenders (main-app's `splitRefundCreditFirst`, re-homed on a sale).
 *
 * Credit first (the business's rule since 2026-09-29): the part the customer
 * paid with credit goes back as credit before any cash or card does, so goods
 * bought with credit cannot be turned into cash by returning them.
 * `explicitCredit` is the cashier's own figure when they chose store credit
 * for all of a refund (or less than the credit-first part).
 */
export function splitRefundCreditFirst(params: {
  amount: number;
  /** Store credit that paid for the sale (its `store_credit` tenders). */
  creditPaid: number;
  /** Credit already given back on this sale's earlier refunds. */
  creditRefunded: number;
  currency: string;
  explicitCredit?: number | null;
}): { credit: number; other: number; restored: number } {
  const { currency } = params;
  const amount = creditMoney(params.amount, currency);
  const restorable = creditMoney(Math.max(0, Number(params.creditPaid) - Number(params.creditRefunded)), currency);
  const named =
    params.explicitCredit === undefined || params.explicitCredit === null
      ? null
      : creditMoney(params.explicitCredit, currency);
  const credit = creditMoney(Math.min(amount, named === null ? restorable : named), currency);
  return {
    credit,
    other: creditMoney(amount - credit, currency),
    // The part of that credit which is the sale's own credit going back.
    restored: creditMoney(Math.min(credit, restorable), currency),
  };
}
