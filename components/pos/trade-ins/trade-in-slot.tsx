"use client";

import * as React from "react";
import { Repeat } from "@/components/icons/i/repeat";
import { registerTenderSlot } from "@/components/pos/tender-slots";

/**
 * posify-cloud (CG-44, D-497): the `trade_in` tender's slot in the payment
 * dialog. Online only (the item goes into stock on the server, which checks
 * the permission, the item and the business's cap per sale). The panel
 * (trade-in-panel.tsx: the item, its serial and condition, the value) loads
 * when the kind is picked, so the till's first load does not carry it.
 */
const TradeInTenderPanel = React.lazy(() => import("@/components/pos/trade-ins/trade-in-panel"));

registerTenderSlot("trade_in", {
  icon: <Repeat className="h-4 w-4" />,
  available: ({ isOffline }) => !isOffline,
  render: (context) => (
    <React.Suspense fallback={null}>
      <TradeInTenderPanel {...context} />
    </React.Suspense>
  ),
});
