"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { cartProductIds, type CartSuggestion } from "@/lib/electronics/till-devices-view";
import type { POSProduct } from "@/lib/pos/pos-types";

/**
 * BT T3 Electronics (D-771), the server's since BT E2 (D-749): the till's suggestion panel under the sale's lines
 * (Settings → POS "Cross-sell"). The server reads the cart's items at this branch (`POST /api/v1/till-devices/suggestions`):
 * the latest-added item's suggestions first, none already on the sale, in stock here only (an item whose stock is not
 * counted always), each naming the item it goes with. One click reads the product as this register sells it and adds it
 * as a tap on its card would. The owner's switch off answers nothing at once; "Hide" puts the panel away for this sale
 * (it comes back with the next). Online only: nothing is shown offline or when nothing is suggested.
 */
export function CrossSellStrip({
  cart,
  registerId,
  locationId,
  offline,
  fp,
  onAdd,
}: {
  cart: ReadonlyArray<{ productId: string; crossSell?: string[] }>;
  registerId: string;
  /** The till's branch (its stock decides what is suggested). */
  locationId: string;
  offline: boolean;
  fp: (value: number) => string;
  onAdd: (product: POSProduct) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const productIds = React.useMemo(() => cartProductIds(cart), [cart]);
  const key = productIds.join(",");
  const [shown, setShown] = React.useState<CartSuggestion[]>([]);
  const [hidden, setHidden] = React.useState(false);
  const [adding, setAdding] = React.useState<string | null>(null);

  // A new sale (an empty cart) brings the panel back.
  React.useEffect(() => {
    if (!key) setHidden(false);
  }, [key]);

  React.useEffect(() => {
    if (offline || hidden || !registerId || !locationId || !key) {
      setShown([]);
      return;
    }
    let live = true;
    native(api.POST("/api/v1/till-devices/suggestions", { body: { productIds: key.split(","), locationId } }))
      .then((answer) => {
        if (live) setShown(answer.on ? (answer.suggestions as unknown as CartSuggestion[]) : []);
      })
      .catch(() => live && setShown([]));
    return () => {
      live = false;
    };
  }, [hidden, key, locationId, offline, registerId]);

  async function add(item: CartSuggestion) {
    setAdding(item.productId);
    try {
      const answer = await native(api.GET("/api/v1/till/products", { params: { query: { registerId, ids: item.productId } } }));
      const found = ((answer.items as unknown as POSProduct[]) ?? []).find((product) => product._id === item.productId);
      if (!found) throw new Error(tSafe("electronics.crossSell.addFailed", "This item could not be added"));
      onAdd(found);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.crossSell.addFailed", "This item could not be added")));
    } finally {
      setAdding(null);
    }
  }

  if (shown.length === 0) return null;
  return (
    <div className="mx-4 my-3 space-y-1.5 sm:mx-5" data-cross-sell-strip="">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{tSafe("electronics.crossSell.till", "Customers also take")}</p>
        <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setHidden(true)} data-cross-sell-hide="">
          {tSafe("electronics.crossSell.hide", "Hide for this sale")}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {shown.map((item) => (
          <button
            key={item.productId}
            type="button"
            className="inline-flex items-center gap-2 rounded-control border border-border bg-popover px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-60"
            onClick={() => void add(item)}
            disabled={adding !== null}
            title={item.forName ? tSafe("electronics.crossSell.with", "With {name}", { name: item.forName }) : undefined}
            data-cross-sell-add={item.productId}
          >
            <span>+ {item.name}</span>
            <span className="tabular-nums text-muted-foreground">{fp(Number(item.price))}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
