import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertPaidByBalancesFits } from "@/lib/gift-cards/balance-tenders";
import {
  giftCardSpendProblem,
  lookupGiftCardByCode,
  readGiftCardSettings,
  redeemGiftCard,
  refundGiftCardRedemption,
} from "@/lib/gift-cards/gift-cards";
import { registerTenderKind } from "@/lib/sales/tenders";
import { reverseEarnForBalanceTender } from "@/lib/loyalty/loyalty";

/**
 * The `gift_card` tender (D-E21): a card's balance spent at the till, in
 * part or in full. The till sends the code (and the PIN when the card has
 * one) in `meta`; `validate` looks the card up — rate-limited per person —
 * checks it can pay, and REPLACES `meta` with the card's id, number and last
 * four, so the code is never stored on the sale. `settle` spends it inside
 * the sale's transaction (its `tx`) with one conditional update; `reverse`
 * gives it back when the sale is voided.
 *
 * Online only: the balance lives on the server.
 */
registerTenderKind({
  kind: "gift_card",
  offline: false,
  requiresCustomer: false,
  cash: false,
  reference: false,

  async validate(tender, context) {
    const { giftCards, currency } = await readGiftCardSettings();
    // Not `enabled`: a business that stops selling cards still takes the ones it sold (R4).
    if (!giftCards.acceptRedemption) throw new ValidationError("Gift cards are not taken as payment: see Settings → Gift cards");
    if (!hasPermission(context.operator.permissions, "gift_cards.redeem")) {
      throw new ValidationError("You cannot take gift cards as payment");
    }
    // Only a miss counts here: the panel's check already counted the lookup, and a sale must not
    // run a busy cashier out of lookups (the miss limit is what stops guessing).
    const card = await lookupGiftCardByCode(tender.meta?.code, { id: context.operator.id, name: context.operator.name }, { withPin: true, countLookup: false }).catch(
      (error: unknown) => {
        if ((error as { statusCode?: number })?.statusCode === 404) throw new ValidationError("No gift card has that code");
        throw error;
      },
    );
    if (card.currency !== currency) throw new ValidationError("This gift card is in another currency");
    const problem = await giftCardSpendProblem(card, { amount: tender.amount, pin: tender.meta?.pin });
    if (problem) throw new ValidationError(problem);
    return {
      kind: tender.kind,
      amount: tender.amount,
      meta: { giftCardId: String(card._id), number: card.number, last4: card.last4 },
    };
  },

  async settle(tender, context) {
    const existing = tender.settlement;
    if (existing && typeof existing.transactionId === "string") return existing;
    const giftCardId = String(tender.meta?.giftCardId ?? "");
    if (!giftCardId) throw new ValidationError("The gift card was not checked: look it up again");
    assertPaidByBalancesFits(context.sale, context.currency);
    const { transaction, card } = await redeemGiftCard({
      giftCardId,
      amount: tender.amount,
      sale: context.sale,
      index: context.index,
      tx: context.tx,
      actor: { id: context.operator.id, name: context.operator.name },
      now: context.now,
    });
    if (tender.kind === "balance") {
      await reverseEarnForBalanceTender({ sale: context.sale, index: context.index, amount: tender.amount, tx: context.tx, actor: { id: context.operator.id, name: context.operator.name }, now: context.now });
    }
    return { transactionId: transaction.id, giftCardId: card.id, number: card.number, last4: card.last4, balanceAfter: transaction.balanceAfter };
  },

  async reverse(_tender, context) {
    await refundGiftCardRedemption({
      sale: context.sale,
      index: context.index,
      tx: context.tx,
      actor: { id: context.operator.id, name: context.operator.name },
      now: context.now,
    });
  },
});
