"use client";

import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api/client";
import { lineTakesPromotions } from "@/lib/marketing/promotions/apply-promotions";
import type { POSCartItem } from "@/lib/pos/pos-types";
import { cartPromotionLines, saleLinesFromCart, type POSSaleDiscount } from "@/lib/pos/sale-math";
import type { SaleQuote } from "@/lib/sales/sale-quote";
import type { FreeGoodsHint } from "@/lib/wholesale/schemes/scheme-rules";

type OfferQuote = Partial<Pick<SaleQuote, "total" | "lines" | "promotions">> & { freeGoods: FreeGoodsHint[] };

export function useOfferQuote(input: {
  registerId: string;
  cart: POSCartItem[];
  customerId: string | null;
  discount: POSSaleDiscount | null;
  priced: boolean;
  freeGoodsEnabled: boolean;
}) {
  const { registerId, cart, customerId, discount, priced, freeGoodsEnabled } = input;
  const [answered, setAnswered] = useState<{ key: string; quote: OfferQuote | null } | null>(null);
  const freeGoodsLines = freeGoodsEnabled
    ? cartPromotionLines(cart, {}).filter(lineTakesPromotions).map(({ productId, qty }) => ({ productId, qty }))
    : [];
  const lines = priced ? saleLinesFromCart(cart) : freeGoodsLines;
  const key = registerId && lines.length ? JSON.stringify({ registerId, lines, customerId, discount, priced, freeGoodsLines }) : "";

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void apiClient.post<OfferQuote>("/api/pos/sales/quote", JSON.parse(key), { signal: controller.signal })
        .then((quote) => {
          if (!controller.signal.aborted) setAnswered({ key, quote });
        })
        .catch(() => {
          if (!controller.signal.aborted) setAnswered({ key, quote: null });
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key]);

  return { quote: key && answered?.key === key ? answered.quote : null, pending: priced && Boolean(key) && answered?.key !== key };
}
