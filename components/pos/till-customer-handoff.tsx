"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { comboCartFields } from "@/lib/pos/combo-cart";
import { toTillCustomer } from "@/lib/pos/till-customer";
import type { POSCartItem, POSProduct } from "@/lib/pos/pos-types";
import { readTillHandoff, TILL_HANDOFF_PARAMS } from "@/lib/pos/till-handoff-link";

/**
 * Gym & Club fixes (B5, B7): the till opened at `/pos?customer=<id>[&plan=<planId>|&product=<id>][&credit=1]` (lib/pos/
 * till-handoff-link.ts): "Sell a plan" on a member, "Renew" on a holding, "Sell at till" on a plan change, "Sell rent at till" on
 * a locker. Read once, then taken off the address: the customer is attached and the plan's line goes in at the till's own price.
 * Online only (the plan's product is read from the server).
 */

async function productOfPlan(planId: string): Promise<string | null> {
  const response = await fetch(`/api/v1/membership-plans/${encodeURIComponent(planId)}`);
  const json = (await response.json().catch(() => null)) as { data?: { productId?: string | null }; productId?: string | null } | null;
  return json?.data?.productId ?? json?.productId ?? null;
}

function TillCustomerHandoff(ctx: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = new URL(window.location.href);
    const asked = readTillHandoff(url.searchParams);
    if (!asked) return;
    for (const key of TILL_HANDOFF_PARAMS) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (ctx.isOffline) {
      toast.error(tSafe("pos.handoff.offline", "The till is offline: pick the customer and the plan by hand, or try again once it is back online."));
      return;
    }
    void (async () => {
      try {
        const customerRes = await fetch(`/api/customers/search?${new URLSearchParams({ id: asked.customerId }).toString()}`);
        const customerJson = (await customerRes.json().catch(() => null)) as { success?: boolean; data?: { customers?: Parameters<typeof toTillCustomer>[0][] } } | null;
        const found = customerJson?.success ? customerJson.data?.customers?.[0] : undefined;
        if (found) ctx.onCustomerChange(toTillCustomer(found));
        else toast.warning(tSafe("pos.handoff.noCustomer", "That customer was not found: pick them by hand."));
        const productId = asked.productId ?? (asked.planId ? await productOfPlan(asked.planId).catch(() => null) : null);
        if (productId) {
          const productsRes = await fetch(`/api/pos/products?${new URLSearchParams({ registerId: ctx.registerId, ids: productId }).toString()}`);
          const productsJson = (await productsRes.json().catch(() => null)) as { success?: boolean; data?: { products?: POSProduct[] } } | null;
          const product = (productsJson?.success ? productsJson.data?.products?.find((entry) => entry._id === productId) : undefined) ?? ctx.productById?.(productId);
          if (!product) {
            toast.warning(tSafe("pos.handoff.noPlan", "That plan is not sold at this till: add it by hand."));
          } else {
            const item: POSCartItem = {
              id: `handoff:${productId}`,
              productId,
              kind: product.kind ?? "service",
              name: product.name,
              price: product.price,
              listPrice: product.price,
              shelfPrice: product.price,
              quantity: 1,
              unit: product.unit ?? { name: "item", symbol: "", decimals: 0 },
              maxStock: product.stock ?? 0,
              taxGroupId: product.taxGroupId ?? null,
              chargeTax: product.chargeTax ?? false,
              ...comboCartFields(product),
              ...(product.planKind ? { planKind: product.planKind } : {}),
            };
            ctx.addLine?.(item);
          }
        }
        if (asked.credit && found) toast.info(tSafe("pos.handoff.credit", "The customer's store credit is ready: pay with Store credit, and the rest another way."));
      } catch {
        toast.error(tSafe("pos.handoff.failed", "The customer and the plan could not be brought to the till: add them by hand."));
      }
    })();
  }, [ctx, tSafe]);

  return null;
}

registerTillExtension({ name: "customer-plan-handoff", host: TillCustomerHandoff });
