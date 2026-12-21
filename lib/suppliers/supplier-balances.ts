import "server-only";

import { eq, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { currencyPriceScale, quantizeToCurrency } from "@/lib/intl/money";
import { executorOf, type InTx } from "@/lib/parties/party-store";
import { suppliers } from "@/lib/pg/schema";

/**
 * The supplier's payable cache (`suppliers.balance_payable`): what the
 * business owes them, for the list and the purchase screens.
 *
 * A cache, never the truth: the truth is P1's bills less G2's payments and
 * P1's purchase returns. Whatever moves the truth moves the cache in the same
 * transaction (`adjustSupplierPayable`, with the caller's `tx`); G2's
 * reconcile overwrites it from the truth (`setSupplierPayableCache`).
 */

/** A supplier's id: a string, or a value that writes one with `toHexString()`. */
export type SupplierIdLike = string | { toHexString(): string };

function idOf(supplierId: SupplierIdLike): string {
  const id = String(supplierId);
  if (!isValidId(id)) throw new ValidationError("Not a valid supplier");
  return id.toLowerCase();
}

/**
 * A bill (+), a payment or a purchase return (−). The sum is rounded to the
 * currency in the same atomic update: a bare `+` of floats would leave
 * 14.729999999999997 where 44.73 − 30 was meant (P1's flow test).
 */
export async function adjustSupplierPayable(
  supplierId: SupplierIdLike,
  delta: number,
  options: InTx & { currency?: string } = {},
): Promise<void> {
  const currency = options.currency ?? "USD";
  const value = quantizeToCurrency(Number(delta), currency);
  if (!value) return;
  const moved = await executorOf(options)
    .update(suppliers)
    .set({
      balancePayable: sql`round(${suppliers.balancePayable} + ${value}::numeric, ${currencyPriceScale(currency)}::int)`,
    })
    .where(eq(suppliers._id, idOf(supplierId)))
    .returning({ _id: suppliers._id });
  if (moved.length !== 1) throw new NotFoundError("Supplier");
}

/** G2's reconcile: the cache set to what the bills and payments say. */
export async function setSupplierPayableCache(supplierId: SupplierIdLike, payable: number, options: InTx = {}): Promise<void> {
  if (!Number.isFinite(payable)) throw new ValidationError("Not a number: payable");
  await executorOf(options).update(suppliers).set({ balancePayable: payable }).where(eq(suppliers._id, idOf(supplierId)));
}
