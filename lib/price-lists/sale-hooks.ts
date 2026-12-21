import "server-only";

import { linePriceFor } from "@/lib/catalog/line-price";
import { registerLinePricing, type ResolvedLinePrice } from "@/lib/sales/sale-hooks";
import { documentPriceLists } from "./price-list-pricing";

/**
 * BT port wave 2 (posmic create-sale's `documentPriceLists` step, CG3 W2-T4): a sale's and a quote's lines priced by the
 * price lists that apply (the customer's own, their group's, the trade type's, the branch's; Settings → POS "Price lists"
 * on). A line a list prices takes the list's price in the catalogue price's place, so the till's price is no override.
 * Posify has one channel for price lists: `pos` (the till and the back office alike).
 */
registerLinePricing({
  name: "bt-price-lists",
  async prices(context) {
    const lines = context.lines.filter((line) => line.kind !== "gift_card" && line.kind !== "combo");
    if (lines.length === 0) return null;
    const pricing = await documentPriceLists({
      customerId: context.customerId,
      groupId: context.groupId,
      channel: "pos",
      locationId: context.locationId,
      currency: context.currency,
      soldAt: context.now,
      timeZone: context.timeZone,
      productIds: lines.map((line) => line.productId),
    });
    if (!pricing || pricing.lists.length === 0) return null;
    const out = new Map<number, ResolvedLinePrice>();
    for (const line of lines) {
      const priced = linePriceFor({
        item: { productId: line.productId, variantId: line.variantId, kind: line.kind, basePrice: line.basePrice, groupPrices: line.groupPrices ?? null },
        qty: line.qty,
        context: { channel: "pos", customerId: context.customerId, locationId: context.locationId },
        customer: context.customerId ? { groupId: context.groupId } : null,
        currency: context.currency,
        priceLists: pricing,
      });
      if (priced.priceList) out.set(line.index, { price: priced.price, priceListId: priced.priceList.listId });
    }
    return out;
  },
});
