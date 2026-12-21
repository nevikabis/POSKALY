import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";
import { readLoyaltySettings, redeemForSale, restoreRedeemedForVoid, reverseEarnForBalanceTender } from "@/lib/loyalty/loyalty";
import { checkRedemption, maxRedeemValue, redemptionMessage } from "@/lib/loyalty/loyalty-rules";
import { assertPaidByBalancesFits } from "@/lib/gift-cards/balance-tenders";
import { registerTenderKind } from "@/lib/sales/tenders";

/**
 * The `loyalty` tender (D-E21): points spent at the till. The till sends the
 * points in `meta.points` and their value as the amount (the same
 * `valueOfPoints` on both sides); the server checks the rules
 * (lib/loyalty/loyalty-rules.ts `checkRedemption`) before anything is written
 * and spends the points inside the sale's transaction (its `tx`), where a
 * conditional update refuses points the customer no longer has. A void gives
 * them back.
 *
 * Online only: the balance lives on the server.
 */
registerTenderKind({
  kind: "loyalty",
  offline: false,
  requiresCustomer: true,
  cash: false,
  reference: false,

  async validate(tender, context) {
    const { loyalty, currency } = await readLoyaltySettings();
    const points = Number(tender.meta?.points);
    const { value, problem } = checkRedemption({
      points,
      balance: context.customer?.balances.loyaltyPoints ?? 0,
      payable: context.total,
      remaining: context.total,
      amount: tender.amount,
      settings: loyalty,
      currency,
    });
    if (problem) throw new ValidationError(redemptionMessage(problem, currency));
    return { kind: tender.kind, amount: value, meta: { points } };
  },

  async settle(tender, context) {
    const { sale, index, tx } = context;
    const existing = tender.settlement;
    if (existing && typeof existing.transactionId === "string") return existing;
    if (!sale.customerId) throw new ValidationError("Loyalty points need a customer on the sale");
    const { loyalty, currency } = await readLoyaltySettings();
    const points = Number(tender.meta?.points);
    // The sale's own lines now: points never pay for a gift card, and all of
    // the sale's points together stay under the share.
    const payable = assertPaidByBalancesFits(sale, currency);
    const spentOnSale = quantizeToCurrency(
      sale.tenders.filter((row) => row.method === "loyalty").reduce((sum, row) => sum + row.amount, 0),
      currency,
    );
    const maxValue = maxRedeemValue(payable, loyalty.maxRedeemPercent, currency);
    if (spentOnSale > maxValue + 1e-9) {
      throw new ValidationError(redemptionMessage({ code: "over_share", maxValue }, currency));
    }
    const { problem } = checkRedemption({
      points,
      balance: Number.MAX_SAFE_INTEGER, // the conditional update below is the balance check
      payable,
      remaining: payable,
      amount: tender.amount,
      settings: loyalty,
      currency,
    });
    if (problem) throw new ValidationError(redemptionMessage(problem, currency));
    const row = await redeemForSale({
      customerId: sale.customerId,
      points,
      value: tender.amount,
      valuePerPoint: loyalty.valuePerPoint,
      currency,
      sale,
      index,
      tx,
      actor: { id: context.operator.id, name: context.operator.name },
      now: context.now,
    });
    // A deposit's balance paid with points: that share earns nothing.
    if (tender.kind === "balance") {
      await reverseEarnForBalanceTender({ sale, index, amount: tender.amount, tx, actor: { id: context.operator.id, name: context.operator.name }, now: context.now });
    }
    return { transactionId: row.id, points, value: tender.amount };
  },

  async reverse(_tender, context) {
    await restoreRedeemedForVoid({
      sale: context.sale,
      index: context.index,
      tx: context.tx,
      actor: { id: context.operator.id, name: context.operator.name },
      now: context.now,
    });
  },
});
