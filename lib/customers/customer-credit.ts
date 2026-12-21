import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * The credit limit's rule, pure and client-safe: the till shows the same
 * answer the server gives (lib/customers/customer-balances.ts).
 *
 * A customer may owe up to their limit. A limit of 0, the default, means no
 * credit sales at all: credit is something the business grants a customer,
 * never something a cashier finds switched on. There is no "unlimited": a
 * business that means it sets a large limit.
 */

export interface CreditStanding {
  creditLimit: number;
  /** What they owe now (`balances.due`, a cache). */
  due: number;
  isActive?: boolean;
}

export type CreditDecision =
  | { allowed: true; available: number; dueAfter: number }
  | {
      allowed: false;
      reason: "no_credit" | "over_limit" | "archived" | "invalid_amount";
      available: number;
    };

/** What is left to sell on credit; never below zero. */
export function creditAvailable(standing: CreditStanding, currency = "USD"): number {
  return quantizeToCurrency(Math.max(0, Number(standing.creditLimit || 0) - Number(standing.due || 0)), currency);
}

/** Whether `amount` more may go on the customer's account. */
export function decideCreditSale(standing: CreditStanding, amount: number, currency = "USD"): CreditDecision {
  const available = creditAvailable(standing, currency);
  const value = quantizeToCurrency(Number(amount), currency);
  if (!(value > 0)) return { allowed: false, reason: "invalid_amount", available };
  if (standing.isActive === false) return { allowed: false, reason: "archived", available };
  if (!(Number(standing.creditLimit) > 0)) return { allowed: false, reason: "no_credit", available };
  if (value > available) return { allowed: false, reason: "over_limit", available };
  return {
    allowed: true,
    available,
    dueAfter: quantizeToCurrency(Number(standing.due || 0) + value, currency),
  };
}
