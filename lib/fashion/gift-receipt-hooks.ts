import "server-only";

import { eq } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { saleReturns } from "@/lib/pg/schema";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * BT port wave 1 (fashion, the shared `gift` switch; posmic BT T3, D-767): a return against a gift receipt is an exchange:
 * the money goes to what is bought next, never back to a payment. Marked on the return (`sale_returns.gift_receipt`).
 * Inside the return's transaction: a refused one rolls the return back.
 */
registerSaleHooks({
  name: "bt-gift-receipt",
  onReturn: {
    async inTransaction({ saleReturn, tx, input }) {
      const request = input as { giftReceipt?: boolean; refundMethod?: string } | undefined;
      if (request?.giftReceipt !== true) return;
      const pos = normalizePosSettings((await getSettingsLean()).pos);
      if (!pos.giftReceipts) throw new ValidationError("Gift receipts are switched off in Settings → POS");
      if (request.refundMethod !== "exchange") throw new ValidationError("A return against a gift receipt is an exchange: the money goes to what is bought next");
      await tx.update(saleReturns).set({ giftReceipt: true }).where(eq(saleReturns._id, saleReturn._id));
    },
  },
});

export {};
