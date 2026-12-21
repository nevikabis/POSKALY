import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { assertPaidByBalancesFits } from "@/lib/gift-cards/balance-tenders";
import { quantizeToCurrency } from "@/lib/intl/money";
import { refundToStoreCredit } from "@/lib/store-credit/refund-to-credit";
import { holdStoreCredit, settleStoreCreditHold } from "@/lib/store-credit/store-credit";
import { restoredCreditExpiry } from "@/lib/store-credit/till";
import { registerTenderKind } from "@/lib/sales/tenders";

/**
 * The `store_credit` tender (D-E21; main-app F4's hold/settle logic on M3's
 * lots): a customer's credit spent at the till.
 *
 * - `validate` refuses more than the customer holds (the cache, for a clear
 *   message before anything is written).
 * - `settle` runs INSIDE the sale's transaction: it holds the credit (the
 *   lots' conditional update, soonest-expiring first) and settles the hold to
 *   the sale. If the sale does not commit, the hold never existed — the
 *   transaction is the release. The key names the sale and the tender, so a
 *   replay settles once (`settleStoreCreditHold` matches its own sale).
 *   Store credit never buys a gift card (R5): with points, gift cards and an
 *   exchange's refund it pays at most the sale less its gift card lines.
 * - `reverse` (a void) gives the credit back as a `sale_reversal` lot,
 *   expiring when the lots it came from would have.
 *
 * Online only: the balance lives on the server.
 *
 * The tender context carries the sale's PostgreSQL `tx` (lib/sales/tenders.ts), and
 * every store credit write here runs in it: the spend points at the sale row, which
 * no other transaction can see before the sale commits.
 */
const holdKeyOf = (saleId: string, index: number) => `sale:${saleId}:tender:${index}`;

registerTenderKind({
  kind: "store_credit",
  offline: false,
  requiresCustomer: true,
  cash: false,
  reference: false,

  async validate(tender, context) {
    if (!context.customer) throw new ValidationError("Store credit needs a customer on the sale");
    if (!context.customer.isActive) throw new ValidationError("This customer is archived");
    const available = quantizeToCurrency(context.customer.balances.storeCredit, context.currency);
    if (tender.amount > available + 1e-9) {
      throw new ValidationError(
        available > 0 ? `The customer has ${available} ${context.currency} of store credit` : "The customer has no store credit",
      );
    }
    return { kind: tender.kind, amount: tender.amount };
  },

  async settle(tender, context) {
    const existing = tender.settlement;
    if (existing && typeof existing.transactionId === "string") return existing;
    const { sale, index, tx } = context;
    if (!sale.customerId) throw new ValidationError("Store credit needs a customer on the sale");
    assertPaidByBalancesFits(sale, context.currency);
    const holdKey = holdKeyOf(String(sale._id), index);
    const actor = { id: context.operator.id, name: context.operator.name };
    const hold = await holdStoreCredit({
      customerId: sale.customerId,
      amount: tender.amount,
      currency: context.currency,
      idempotencyKey: holdKey,
      locationId: sale.locationId,
      actor,
      tx,
      now: context.now,
    });
    const settled = await settleStoreCreditHold({ idempotencyKey: holdKey, saleId: sale._id, tx });
    if (!settled) throw new ValidationError("The store credit held for this sale was given back: take the payment again");
    // accounting: store_credit_redeem (M3's marker in settleStoreCreditHold)
    // G1: the sale's own tender line (postings.ts saleJournal): posts nothing by itself.
    return { transactionId: hold.id, holdKey };
  },

  async reverse(tender, context) {
    const { sale, index, tx } = context;
    if (!sale.customerId) return;
    const holdKey = holdKeyOf(String(sale._id), index);
    await refundToStoreCredit({
      customerId: sale.customerId,
      amount: tender.amount,
      saleId: sale._id,
      locationId: sale.locationId,
      restore: true,
      expiresAt: await restoredCreditExpiry(holdKey, tx, context.now),
      reason: `Sale ${sale.number} voided`,
      actor: { id: context.operator.id, name: context.operator.name },
      idempotencyKey: `void:${String(sale._id)}:tender:${index}`,
      currency: context.currency,
      tx,
    });
    // accounting: store_credit_issue (source sale_reversal: Dr the voided tender share / Cr store_credit_payable)
    // G1: the void's reversal of the sale's journal carries it: posts nothing by itself.
  },
});
