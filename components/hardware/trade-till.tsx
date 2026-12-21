"use client";

import { useEffect, useState } from "react";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { tradeGet, type TillTrade } from "@/lib/hardware/trade-api";
import { TradeTermsLine } from "./trade-terms-line";

/**
 * BT HP2 (D-750; 08-hardware.md "Contractor, Builder, Engineer", 10-auto-parts.md "Garage/Fleet/Taxi/Insurance"): the till's
 * trade chip. Once a customer is chosen (online), their trade (Contractor, Builder, Engineer, Garage, Fleet, Taxi,
 * Insurance or the shop's own), the price list their trade buys at (the server prices the sale by it), the credit left,
 * the payment terms, the open projects and whether the shop lets their trade buy below the price floor. A customer with no
 * trade, or a till offline, draws nothing. Any shop may use it (D-774's trade types are shared).
 */
const cache = new Map<string, TillTrade | null>();

function TradeChip(context: TillExtensionContext) {
  const customerId = context.customer?._id ?? null;
  const [trade, setTrade] = useState<TillTrade | null>(customerId ? (cache.get(customerId) ?? null) : null);
  useEffect(() => {
    if (!customerId || context.isOffline) {
      setTrade(null);
      return;
    }
    if (cache.has(customerId)) {
      setTrade(cache.get(customerId) ?? null);
      return;
    }
    let live = true;
    tradeGet<TillTrade>(`/customers/${customerId}`)
      .then((answer) => {
        const kept = answer.tradeType ? answer : null;
        cache.set(customerId, kept);
        if (live) setTrade(kept);
      })
      .catch(() => {
        if (live) setTrade(null);
      });
    return () => {
      live = false;
    };
  }, [customerId, context.isOffline]);
  if (!trade || trade.customerId !== customerId || context.isOffline) return null;
  return (
    <div className="max-w-[520px]" data-testid="till-trade-chip">
      <TradeTermsLine trade={trade} fp={context.fp} />
    </div>
  );
}

registerTillExtension({ name: "trade-terms", customer: TradeChip });
