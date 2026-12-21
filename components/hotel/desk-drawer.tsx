"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { drawerBody, readDeskDrawer, type DeskDrawer } from "@/lib/hotel/hotel-billing-api";

/**
 * HC lane B (D-811, HC-03): the drawer the front desk's money goes into: the register session open at this device. Shown above
 * a deposit, a folio payment or a refund; without one open, the desk opens the drawer at the POS, or (with
 * `hotel.cash_without_drawer`, which the server checks) gives a reason that goes in the Activity log.
 */
export function useDeskDrawer() {
  const [drawer, setDrawer] = useState<DeskDrawer | null>(null);
  const [loading, setLoading] = useState(true);
  const [reason, setReason] = useState("");
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setDrawer(await readDeskDrawer());
    } catch {
      setDrawer(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  return { drawer, loading, reason, setReason, refresh, body: () => drawerBody(drawer, reason) };
}

export function DeskDrawerLine({ state }: { state: ReturnType<typeof useDeskDrawer> }) {
  const t = useTranslations("hotel.drawer");
  if (state.loading) return null;
  if (state.drawer) return <p className="text-caption text-ink-3" data-testid="hotel-desk-drawer">{t("open", { number: state.drawer.number })}</p>;
  return (
    <div className="space-y-1" data-testid="hotel-desk-drawer">
      <p className="text-warning">{t("none")}</p>
      <Input className="w-80" aria-label={t("reason")} placeholder={t("reason")} value={state.reason} onChange={(event) => state.setReason(event.target.value)} />
    </div>
  );
}
