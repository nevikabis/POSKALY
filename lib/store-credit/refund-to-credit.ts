import "server-only";

import type { InTx } from "@/lib/parties/party-store";
import { issueStoreCredit, type StoreCreditActor, type StoreCreditRow } from "@/lib/store-credit/store-credit";
import type { CustomerSaleView } from "@/lib/customers/customer-types";

/**
 * Refunding to store credit (main-app's R8 refund-to-credit, without orders
 * or payment rows): the part of a refund the business gives as credit instead
 * of handing back. T1's return dialog calls L1's issue, which lands here;
 * G2's refunds the same.
 *
 * Nothing leaves a cash account: the customer is owed it as credit
 * (`store_credit_payable`, G1's posting of `store_credit_issue`).
 */

/** Why a refund cannot go to store credit, or null when it can. */
export function storeCreditRefundProblem(customer: Pick<CustomerSaleView, "id" | "isActive"> | null): string | null {
  // A walk-in sale has no customer, so there is nobody to hold the credit.
  if (!customer) return "Store credit needs a customer. This sale was a walk-in, so refund it another way.";
  if (!customer.isActive) return "This customer is archived. Restore them to give them store credit.";
  return null;
}

/**
 * Give the store-credit part of a refund as a lot. `restore` marks it as the
 * sale's own credit going back (the credit-first part of
 * `splitRefundCreditFirst`), else a refund to credit. Idempotent on the key:
 * the same refund retried gives nothing more.
 */
/** A record's id: a string, or a value that writes one with `toHexString()`. */
type IdLike = string | { toHexString(): string };

export async function refundToStoreCredit(params: {
  customerId: IdLike;
  amount: number;
  saleId: IdLike;
  returnId?: IdLike | null;
  locationId?: IdLike | null;
  restore?: boolean;
  expiresAt?: Date | null;
  reason?: string;
  actor?: StoreCreditActor | null;
  idempotencyKey: string;
  currency?: string;
} & InTx): Promise<StoreCreditRow> {
  return issueStoreCredit({
    customerId: params.customerId,
    amount: params.amount,
    currency: params.currency,
    expiresAt: params.expiresAt ?? null,
    source: params.restore ? "sale_reversal" : "return_refund",
    saleId: params.saleId,
    returnId: params.returnId ?? null,
    locationId: params.locationId ?? null,
    note: params.reason || "Refunded as store credit",
    actor: params.actor,
    idempotencyKey: params.idempotencyKey,
    tx: params.tx,
  });
}
