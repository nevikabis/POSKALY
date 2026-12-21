import "server-only";

import { and, eq, gt, gte, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { currencyPriceScale, quantizeToCurrency } from "@/lib/intl/money";
import { executorOf, type InTx } from "@/lib/parties/party-store";
import { customers } from "@/lib/pg/schema";
import { decideCreditSale, type CreditDecision } from "@/lib/customers/customer-credit";

/**
 * The customer's balance caches (`customers.balance_due`,
 * `balance_store_credit`, `balance_loyalty_points`), and the one atomic
 * credit check. These are the seams T1, G2 and L1 write through.
 *
 * A cache, never the truth: `due` is the sum of the sales' dues less the
 * receipts against them (T1's Sale.due, G2's CustomerReceipt), `loyaltyPoints`
 * the sum of L1's loyalty events, `storeCredit` what the live lots hold
 * (lib/store-credit refreshes it itself). G2's reconcile rebuilds all three
 * from their truth with `setCustomerBalanceCaches`; anything that moves the
 * truth moves the cache in the same transaction with the functions below.
 *
 * Every function takes the caller's transaction (`tx`): the cache moves with
 * the sale, the receipt or the loyalty event, or not at all.
 */

/** A customer's id: a string, or a value that writes one with `toHexString()`. */
export type CustomerIdLike = string | { toHexString(): string };

type Options = InTx & { currency?: string };

function idOf(customerId: CustomerIdLike): string {
  const id = String(customerId);
  if (!isValidId(id)) throw new ValidationError("Not a valid customer");
  return id.toLowerCase();
}

/** `column + amount`, rounded to the currency in the same write (Mongo's `roundedMoneyIncrement`). */
function roundedAdd(column: typeof customers.balanceDue, amount: number, currency: string) {
  return sql`round(${column} + ${amount}::numeric, ${currencyPriceScale(currency)}::int)`;
}

/**
 * Put `amount` on a customer's account for a credit sale (T1), if their limit
 * allows it — checked and moved in one conditional update, so two tills
 * selling to the same customer at once cannot both pass the limit.
 *
 * Returns the decision: when refused, nothing moved, and `reason` says why
 * (`no_credit`: their limit is 0; `over_limit`; `archived`). The check reads
 * the cache, which G2's reconcile keeps true.
 */
export async function reserveCustomerDue(customerId: CustomerIdLike, amount: number, options: Options = {}): Promise<CreditDecision> {
  const currency = options.currency ?? "USD";
  const value = quantizeToCurrency(Number(amount), currency);
  const id = idOf(customerId);
  const executor = executorOf(options);
  const moved = await executor
    .update(customers)
    .set({ balanceDue: roundedAdd(customers.balanceDue, value, currency) })
    .where(
      and(
        eq(customers._id, id),
        eq(customers.isActive, true),
        gt(customers.creditLimit, 0),
        // Rounded as the cache is: a sum a hair over the limit is not over it.
        sql`${roundedAdd(customers.balanceDue, value, currency)} <= ${customers.creditLimit}`,
      ),
    )
    .returning({ _id: customers._id });
  const [customer] = await executor
    .select({ creditLimit: customers.creditLimit, due: customers.balanceDue, isActive: customers.isActive })
    .from(customers)
    .where(eq(customers._id, id))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const due = Number(customer.due ?? 0);
  if (moved.length === 1) {
    return {
      allowed: true,
      available: quantizeToCurrency(Math.max(0, Number(customer.creditLimit ?? 0) - due), currency),
      dueAfter: due,
    };
  }
  // Refused: say why, from the customer as they stand (before this amount).
  const decision = decideCreditSale(
    { creditLimit: Number(customer.creditLimit ?? 0), due, isActive: customer.isActive !== false },
    value,
    currency,
  );
  return decision.allowed ? { allowed: false, reason: "over_limit", available: decision.available } : decision;
}

/**
 * Move the due cache without a limit check: a receipt against the due (G2,
 * negative), a credit sale voided or returned (T1, negative), a back-office
 * invoice the business chose to put on account (positive).
 */
export async function adjustCustomerDue(customerId: CustomerIdLike, delta: number, options: Options = {}): Promise<void> {
  const currency = options.currency ?? "USD";
  const value = quantizeToCurrency(Number(delta), currency);
  if (!value) return;
  const moved = await executorOf(options)
    .update(customers)
    .set({ balanceDue: roundedAdd(customers.balanceDue, value, currency) })
    .where(eq(customers._id, idOf(customerId)))
    .returning({ _id: customers._id });
  if (moved.length !== 1) throw new NotFoundError("Customer");
}

/**
 * Move the loyalty points cache with L1's loyalty event (earn +, redeem/reverse −).
 * `atLeast`: only if the cache holds that many (spending); null when it does not.
 * Returns the cache after the move (the row's `balanceAfter`).
 */
export async function adjustCustomerLoyaltyPoints(
  customerId: CustomerIdLike,
  delta: number,
  options: InTx & { atLeast?: number } = {},
): Promise<number | null> {
  const id = idOf(customerId);
  const executor = executorOf(options);
  const filter =
    options.atLeast === undefined
      ? eq(customers._id, id)
      : and(eq(customers._id, id), gte(customers.balanceLoyaltyPoints, options.atLeast));
  const [customer] =
    Number.isFinite(delta) && delta !== 0
      ? await executor
          .update(customers)
          .set({ balanceLoyaltyPoints: sql`${customers.balanceLoyaltyPoints} + ${delta}` })
          .where(filter)
          .returning({ points: customers.balanceLoyaltyPoints })
      : await executor.select({ points: customers.balanceLoyaltyPoints }).from(customers).where(filter).limit(1);
  if (!customer) {
    if (options.atLeast === undefined) throw new NotFoundError("Customer");
    return null;
  }
  return Number(customer.points ?? 0);
}

/**
 * Overwrite caches with what their truth says: G2's reconcile (and L1's and
 * lib/store-credit's own rebuilds). Only the fields given are written.
 */
export async function setCustomerBalanceCaches(
  customerId: CustomerIdLike,
  values: { due?: number; storeCredit?: number; loyaltyPoints?: number },
  options: InTx = {},
): Promise<void> {
  const set: Partial<Pick<typeof customers.$inferInsert, "balanceDue" | "balanceStoreCredit" | "balanceLoyaltyPoints">> = {};
  for (const key of ["due", "storeCredit", "loyaltyPoints"] as const) {
    const value = values[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value)) throw new ValidationError(`Not a number: ${key}`);
    if (key === "due") set.balanceDue = value;
    else if (key === "storeCredit") set.balanceStoreCredit = Math.max(0, value);
    else set.balanceLoyaltyPoints = value;
  }
  if (Object.keys(set).length === 0) return;
  await executorOf(options).update(customers).set(set).where(eq(customers._id, idOf(customerId)));
}
