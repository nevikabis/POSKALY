import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { cashBranchOf, defaultMoneyAccountId, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { newId } from "@/lib/ids";
import { idOf } from "@/lib/inventory/stock-db";
import { quantizeToCurrency } from "@/lib/intl/money";
import { saysCash } from "@/lib/purchasing/payment-method";
import type { SupplierRefundRecord } from "@/lib/purchasing/purchase-records";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { actorRef, assertNotFuture, dayOf } from "@/lib/purchasing/purchasing-context";
import type { RecordSupplierRefundInput } from "@/lib/purchasing/purchasing-schemas";

/**
 * Money a supplier pays back: a purchase return's credit no bill took
 * (`recordPurchaseReturnRefund`), or a payment's advance no bill will take
 * (`refundSupplierAdvance`). Both check and record it the same way, here:
 * at most what is left with the supplier, dated neither before the document
 * nor after today, into a cash or bank account (by default the branch's cash
 * when the words say cash, else the default bank, as a payment's). Each
 * refund posts its own journal (lib/accounting/postings.ts
 * `supplierRefundJournal`) and raises the supplier's payable by its amount.
 */

/** Who may record money a supplier paid back: whoever pays suppliers. */
export const SUPPLIER_REFUND_PERMISSION = "purchasing.pay";

/** Checks a refund against what is left and builds its row (the transaction checks the amount again). */
export async function buildSupplierRefund(
  input: RecordSupplierRefundInput,
  context: {
    /** What is still with the supplier: the return's unapplied credit, the payment's unallocated advance. */
    available: number;
    /** The document's own date: a refund never comes before it. */
    notBefore: Date;
    locationId: string;
    currency: string;
    actor: Pick<PurchasingViewer, "userId" | "name" | "scope">;
    key?: string;
  },
): Promise<SupplierRefundRecord> {
  const q = (value: number) => quantizeToCurrency(value, context.currency);
  const amount = q(input.amount);
  if (!(amount > 0)) throw new ValidationError({ amount: ["A refund brings something back"] });
  const available = q(context.available);
  if (amount > available) {
    throw new ValidationError({ amount: [available > 0 ? `At most ${available} is left to pay back` : "Nothing is left with the supplier to pay back"] });
  }
  await assertNotFuture(input.receivedAt, "receivedAt");
  const at = input.receivedAt ?? new Date();
  if (dayOf(at) < dayOf(context.notBefore)) {
    throw new ValidationError({ receivedAt: [`A refund cannot be dated before ${dayOf(context.notBefore)}`] });
  }
  const account = await requireMoneyAccount(
    input.accountId ?? (await defaultMoneyAccountId(saysCash(input.method) ? "cash" : "bank", context.locationId)),
    { scope: context.actor.scope },
  );
  // Money review gap 2: a branch's cash sits at its own branch on the journal, whichever branch the document is (as a receipt's).
  const accountLocationId = await cashBranchOf(account);
  return {
    _id: newId(),
    amount,
    at,
    accountId: idOf(account._id),
    ...(accountLocationId ? { accountLocationId: idOf(accountLocationId) } : {}),
    ...(input.method ? { method: input.method } : {}),
    ...(input.reference ? { reference: input.reference } : {}),
    ...(input.note ? { note: input.note } : {}),
    by: actorRef(context.actor),
    ...(context.key ? { key: context.key } : {}),
  };
}

/** A refund as the screens read it. */
export interface SupplierRefundView {
  id: string;
  amount: number;
  at: string;
  accountId: string;
  method?: string;
  reference?: string;
  note?: string;
  by?: string;
}

export function supplierRefundView(refund: SupplierRefundRecord): SupplierRefundView {
  return {
    id: String(refund._id),
    amount: refund.amount,
    at: refund.at.toISOString(),
    accountId: String(refund.accountId),
    ...(refund.method ? { method: refund.method } : {}),
    ...(refund.reference ? { reference: refund.reference } : {}),
    ...(refund.note ? { note: refund.note } : {}),
    ...(refund.by?.name ? { by: refund.by.name } : {}),
  };
}
