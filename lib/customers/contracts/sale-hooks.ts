import "server-only";

import { registerLinePricing } from "@/lib/sales/sale-hooks";
import { contractPriceOf } from "@/lib/till-core/contract-prices";
import { perBaseUnit } from "@/lib/till-core/pack-units";
import { contractDayOf, contractPricingFor } from "./contract-pricing";

/**
 * BT port wave 3: posmic's B2B contract prices at the till and on Posify's back-office invoice. Posmic's create-sale asked
 * `contractPricingFor` itself; here it is a line-pricing hook, registered before price lists (lib/sales/tender-modules.ts):
 * the first module to price a line wins, and a contract line wins over every list (posmic's order).
 */
registerLinePricing({
  name: "bt-customer-contracts",
  async prices(context) {
    if (!context.customerId) return null;
    const lines = context.lines.filter((line) => line.kind !== "gift_card" && line.kind !== "combo");
    if (lines.length === 0) return null;
    const day = contractDayOf(context.now, context.timeZone);
    const contract = await contractPricingFor(context.customerId, day);
    if (!contract?.lines.length) return null;
    const out = new Map<number, number>();
    for (const line of lines) {
      const priced = contractPriceOf({
        lines: contract.lines,
        // Posmic CG-37 (D-490): a pack's line is matched in packs (a contract's pack line, or its minimum in packs).
        item: { productId: line.productId, variantId: line.variantId, pack: line.pack ?? null, qty: line.pack ? (line.packQty ?? line.qty) : line.qty, kind: line.kind },
        day: contract.day,
        shelfPrice: line.basePrice,
        currency: context.currency,
      });
      // The engine reads a module's price per base unit: a pack's price ÷ factor.
      if (priced) out.set(line.index, line.pack ? perBaseUnit(priced.price, line.pack.factor) : priced.price);
    }
    return out;
  },
});

export {};
