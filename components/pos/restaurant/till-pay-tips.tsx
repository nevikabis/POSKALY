"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Button } from "@/components/ui/button";
import { PayTipsDialog } from "@/components/restaurant/tip-payouts-dialog";
import { apiClient } from "@/lib/api/client";
import { rstT3Api } from "@/lib/restaurant/rst-t3-client";

/**
 * rst-t3 (Posmic RST15 "Pay tips" at the till): a manager pays a waiter their tips out of this register's open drawer (a
 * cash-out there, so the closing expects that much less cash). Shown only to who may (the owed list answers them).
 */
export function TillPayTipsButton({ slot, registerId, locationId, formatPrice }: { slot: HTMLElement | null; registerId: string; locationId: string; formatPrice: (amount: number) => string }) {
  const t = useTranslations("restaurant.till.tips");
  const [allowed, setAllowed] = useState(false);
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    rstT3Api
      .tipsOwed()
      .then(() => live && setAllowed(true))
      .catch(() => live && setAllowed(false));
    return () => {
      live = false;
    };
  }, []);

  async function start() {
    // The drawer's open session, read now: the payout comes out of it (none open: the branch's cash).
    const view = await apiClient.get<{ _id?: string; status?: string } | null>("/api/pos/registers/session", { query: { registerId } }).catch(() => null);
    setSessionId(view && view.status === "open" && view._id ? view._id : null);
    setOpen(true);
  }

  if (!allowed || !slot) return null;
  return createPortal(
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => void start()} data-till-pay-tips="">
        <HandCoins className="size-4" />
        {t("open")}
      </Button>
      <PayTipsDialog open={open} locationId={locationId} registerSessionId={sessionId} formatPrice={formatPrice} onClose={() => setOpen(false)} />
    </>,
    slot,
  );
}
