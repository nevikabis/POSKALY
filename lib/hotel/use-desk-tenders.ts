"use client";

import { useEffect, useMemo, useState } from "react";
import { tendersOfShop } from "@/lib/payments/shop-tenders";
import { useCurrency } from "@/providers/currency-provider";
import { DESK_TENDERS, hGet, type DeskTender } from "./hotel-api";

/**
 * Posmic POS-096 / POS-107 (`use-desk-tenders.ts`, `useShopTenders`), B3 of the hotel QA (10 Dec): the ways to pay the front desk
 * offers: of the desk's tenders, those the shop switched on in Settings → Ways to pay (`GET /api/hotel/pay-ways`; posmic reads
 * them off its shell) and that work in the shop's currency (no bKash, Nagad or Rocket outside BDT). The deposit, the folio
 * payment, the booking's advance, the refund and the settlement all use it. Read once per page load.
 */
let payWaysOnce: Promise<readonly string[] | null> | null = null;
const readPayWays = () =>
  (payWaysOnce ??= hGet<{ payWays: string[] }>("/pay-ways")
    .then((answer) => answer.payWays)
    .catch(() => {
      payWaysOnce = null;
      return null;
    }));

export function useDeskTenders(): DeskTender[] {
  const { currency } = useCurrency();
  const [payWays, setPayWays] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    void readPayWays().then((ways) => {
      if (live) setPayWays(ways);
    });
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => tendersOfShop(DESK_TENDERS, { currency: currency.code, payWays }), [currency.code, payWays]);
}
