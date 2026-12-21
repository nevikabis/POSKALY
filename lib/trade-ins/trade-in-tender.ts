import { db } from "@/lib/pg/client";
import { ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { quantizeToCurrency } from "@/lib/intl/money";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { registerTenderKind } from "@/lib/port-shims/tender-settlement";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { tradeInCapProblem } from "./trade-in-rules";
import { reverseTradeIn, takeTradeIn, tradeInOf, tradeInProduct } from "./trade-ins";

/**
 * posify-cloud (CG-44, D-497): the `trade_in` tender, in the open tender
 * registry (reserved seam 5). Imported by lib/sales/tender-modules.ts, which
 * every sale path loads.
 *
 * - Taken in the back office and at the web till (both channels), never
 *   offline: it takes stock in and checks the catalogue, which live on the
 *   server, so an offline replay is refused by the registry and the web till
 *   does not offer it while offline. The Android till does not offer it yet.
 * - Needs `pos.trade_in`, and the plan's inventory module (the item goes into
 *   stock). Settings → Payments switches it on (`tenders.enabled`) and may cap
 *   what the trade-ins on one sale come to (`tenders.tradeInCap`, checked over
 *   all of a sale's tenders before anything is written).
 * - Not a drawer kind (no cash moves), no customer needed, no reference, no tip (sale-tip.ts); listed after
 *   the balance kinds (no `order`: registration order, after gift cards).
 * - settle: the item into stock at its value (lib/trade-ins/trade-ins.ts);
 *   reverse (a void): out again. The tender's debit is inventory.
 */
registerTenderKind({
  kind: "trade_in",
  online: true,
  requiresCustomer: false,
  drawer: false,
  reference: false,

  async validate(tender, context) {
    if (!hasPermission(context.operator.permissions, "pos.trade_in")) throw new ValidationError("You cannot take trade-ins");
    const item = tradeInOf(tender);
    await tradeInProduct(db, item);
    // The cap is on the sale's trade-ins together: the hook below checks it before any tender is.
    return { kind: tender.kind, amount: tender.amount, meta: { tradeIn: { ...item } } };
  },

  async settle(tender, context) {
    if (tender.settlement && typeof tender.settlement.tradeInId === "string") return tender.settlement;
    return takeTradeIn(tender, { sale: context.sale, index: context.index, tx: context.tx, operator: context.operator, now: context.now });
  },

  async reverse(_tender, context) {
    await reverseTradeIn({ sale: context.sale, index: context.index, tx: context.tx, operator: context.operator, now: context.now });
  },
});

registerSaleHooks({
  name: "trade-ins",
  // The cap is on the sale: every trade-in tender of it together. BT port wave 4: Posify's hooks have no step before the
  // write, so it is checked in the sale's transaction, and a sale over the cap is rolled back. The traded-in items' stock
  // caches are kept by Posify's stock writer.
  onSale: {
    async inTransaction({ sale }) {
      if (!sale.tenders.some((tender) => tender.method === "trade_in")) return;
      const tenders = normalizeTenderSettings((await getSettingsLean()).tenders);
      const problem = tradeInCapProblem(
        sale.tenders.map((tender) => ({ kind: tender.method, amount: quantizeToCurrency(tender.amount, sale.currency) })),
        tenders.tradeInCap,
      );
      if (problem) throw new ValidationError(problem);
    },
  },
});
