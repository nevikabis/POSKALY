import "server-only";

import type { TillSeat } from "@/lib/access/role-limits";
import { registerLinePricing } from "@/lib/sales/sale-hooks";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { priceFloorNeeds } from "./price-floors";

/**
 * BT port wave 2 (posmic create-sale's `priceFloorNeeds` step, BT A shared D-774, HP2 D-750): while Settings → POS
 * "Price floor" is on, a till line sold under its product's floor needs `pos.below_floor`. A seat without it is asked for
 * a colleague's PIN by Posify's manager approval (lib/pos/manager-approval.ts, through `requirePinOverride`'s gate);
 * a trade type the shop lets buy below the floor passes. Typed charges are not floored (no floor is set on them).
 */
registerLinePricing({
  name: "bt-price-floor",
  async needs(context) {
    if (context.offlineReplay || context.priced.length === 0) return [];
    const pos = normalizePosSettings((await getSettingsLean()).pos);
    if (pos.priceFloor !== true) return [];
    return priceFloorNeeds(
      { isOwner: context.seat.isOwner, permissions: context.seat.permissions } as TillSeat,
      context.priced.map((line) => ({
        cartIndex: line.cartIndex,
        item: { productId: line.productId, name: line.name },
        price: line.price,
        qty: line.qty,
        lineDiscount: line.lineDiscount,
        combo: line.combo ? true : undefined,
      })),
      { locationId: context.locationId, offlineReplay: context.offlineReplay, on: true, customerId: context.customerId },
    );
  },
});
