"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Star } from "@/components/icons/i/star";
import { registerReceiptSlot } from "@/components/pos/receipt-slots";
import { registerTillExtension } from "@/components/pos/till-extensions";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { SaleDetail } from "@/lib/sales/sale-read";

/**
 * The points lines under a receipt's totals (L1): earned on this sale, spent
 * on it, and the customer's balance after (when Settings → Receipt shows
 * it). From `saleDetail().extras.loyalty`, the server's own figures; a sale
 * queued offline prints none (its points are worked out when it syncs).
 *
 * The printed lines are plain functions without hooks, so their words come
 * from a label set the till keeps current (`LoyaltyLabels`, mounted with the
 * terminal through registerTillExtension).
 */

interface SaleLoyalty {
  earned: number;
  redeemed: number;
  balance: number;
  showBalance: boolean;
}

const labels = { earned: "Points earned", redeemed: "Points spent", balance: "Points balance" };

function loyaltyOf(sale: SaleDetail | null): SaleLoyalty | null {
  const extra = (sale?.extras as { loyalty?: SaleLoyalty } | undefined)?.loyalty;
  return extra && (extra.earned !== 0 || extra.redeemed !== 0 || extra.showBalance) ? extra : null;
}

/** Also mounted beside Print invoice on a sale's page, which prints these lines too. */
export function LoyaltyLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  React.useEffect(() => {
    Object.assign(labels, {
      earned: tSafe("loyalty.receipt.earned", "Points earned"),
      redeemed: tSafe("loyalty.receipt.redeemed", "Points spent"),
      balance: tSafe("loyalty.receipt.balance", "Points balance"),
    });
  }, [tSafe]);
  return null;
}

function LoyaltyComplete({ loyalty }: { loyalty: SaleLoyalty }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <p className="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
      <Star className="h-4 w-4 text-amber-500" />
      {loyalty.earned > 0
        ? tSafe("loyalty.receipt.completeEarned", "{earned} points earned · {balance} points now", { earned: loyalty.earned.toLocaleString(), balance: loyalty.balance.toLocaleString() })
        : tSafe("loyalty.receipt.completeBalance", "{balance} points now", { balance: loyalty.balance.toLocaleString() })}
    </p>
  );
}

registerReceiptSlot({
  name: "loyalty",
  printedLines: (sale) => {
    const loyalty = loyaltyOf(sale);
    if (!loyalty) return [];
    return [
      ...(loyalty.earned !== 0 ? [{ label: labels.earned, value: loyalty.earned.toLocaleString() }] : []),
      ...(loyalty.redeemed !== 0 ? [{ label: labels.redeemed, value: loyalty.redeemed.toLocaleString() }] : []),
      ...(loyalty.showBalance ? [{ label: labels.balance, value: loyalty.balance.toLocaleString() }] : []),
    ];
  },
  complete: (sale) => {
    const loyalty = loyaltyOf(sale);
    return loyalty ? <LoyaltyComplete loyalty={loyalty} /> : null;
  },
});

registerTillExtension({ name: "loyalty-labels", host: LoyaltyLabels });
