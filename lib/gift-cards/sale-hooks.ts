import "server-only";

import { sendGiftCardEmails } from "@/lib/gift-cards/gift-card-email";
import { issueGiftCardsForSale, takeBackGiftCardsForReturn, takeBackGiftCardsForVoid } from "@/lib/gift-cards/gift-cards";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";

/**
 * Gift cards on the sale's lifecycle (T1's lib/sales/sale-hooks.ts):
 * - a sale's `gift_card` lines mint or reload their cards inside its
 *   transaction (a sale that does not commit sells no card); once it has
 *   committed, the codes a buyer asked for by email are sent;
 * - a return of a `gift_card` line takes the unspent cards back;
 * - a void takes back every card the sale sold or reloaded, or is refused
 *   if one was spent.
 *
 * Registered before loyalty's hooks (lib/sales/tender-modules.ts). Each writes
 * through the event's `tx`; a hook with something to write refuses an event
 * without one (gift-card-store.ts `requireTx`).
 */
registerSaleHooks({
  name: "gift-cards",
  onSale: {
    async inTransaction({ sale, operator, tx, now, offlineReplay }) {
      await issueGiftCardsForSale(sale, { tx, actor: { id: operator.id, name: operator.name }, now, offlineReplay });
    },
    async afterCommit({ sale }) {
      await sendGiftCardEmails(sale);
    },
  },
  onReturn: {
    async inTransaction({ sale, saleReturn, operator, tx, now }) {
      await takeBackGiftCardsForReturn(sale, saleReturn, { tx, actor: { id: operator.id, name: operator.name }, now });
    },
  },
  onVoid: {
    async inTransaction({ sale, operator, tx, now }) {
      await takeBackGiftCardsForVoid(sale, { tx, actor: { id: operator.id, name: operator.name }, now });
    },
  },
});
