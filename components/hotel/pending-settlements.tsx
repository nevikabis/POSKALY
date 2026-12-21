"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { hGet } from "@/lib/hotel/hotel-api";
import type { StaySettlement } from "@/lib/hotel/hotel-booking-api";
import { SettlementPanel } from "./settlement-panel";

/**
 * HC lane C (D-812, HC-11): the "refund pending" and "to collect" list of the branch: cancelled and no-show bookings whose
 * advance is still to give back (a refund failed, or the night audit's no-show waits for the desk) or whose fee above the
 * advance is still to collect. Hidden when nothing waits; each row acts through SettlementPanel.
 */
export function PendingSettlements({ branchId, canAct, changed }: { branchId: string; canAct: boolean; changed: number }) {
  const t = useTranslations("hotel.settlement");
  const [rows, setRows] = useState<StaySettlement[]>([]);

  const load = useCallback(async () => {
    const answer = await hGet<{ settlements: StaySettlement[] }>("/settlements", { locationId: branchId || undefined }).catch(() => ({ settlements: [] as StaySettlement[] }));
    setRows(answer.settlements);
  }, [branchId]);
  useEffect(() => void load(), [load, changed]);

  if (!rows.length) return null;
  return (
    <section className="space-y-2" data-testid="hotel-pending-settlements">
      <h2 className="text-body font-semibold">{t("pendingTitle", { count: rows.length })}</h2>
      {rows.map((row) => (
        <SettlementPanel
          key={row.id}
          settlement={row}
          canAct={canAct}
          onChanged={(next) => {
            const done = (next.refundStatus === "none" || next.refundStatus === "done" || next.refundStatus === "by_hand") && next.dueStatus !== "pending" && next.dueStatus !== "review";
            setRows(done ? rows.filter((entry) => entry.id !== next.id) : rows.map((entry) => (entry.id === next.id ? next : entry)));
          }}
        />
      ))}
    </section>
  );
}
