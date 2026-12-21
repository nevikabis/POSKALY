"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { deliveryApi, heldByRider, type Delivery } from "@/lib/restaurant/delivery-view";

/**
 * rst-t4 (posmic deliveries-panel.tsx, CG-35 D-469): at the till, what the riders bring back: the deliveries delivered
 * unpaid and not handed in yet, by rider, with what each holds by the way it was collected. "Take in" pays each one's tab
 * at this register with that tender (`dlv-<id>`, once: a delivery handed in already is refused, never charged twice).
 */
export function DeliveriesPanel({ open, branchId, registerId, formatPrice, onClose, onTakenIn }: { open: boolean; branchId: string; registerId: string | null; formatPrice: (amount: number) => string; onClose: () => void; onTakenIn?: () => void }) {
  const t = useTranslations("restaurant.deliveries.handIn");
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDeliveries((await deliveryApi.toHandIn(branchId, registerId)).deliveries);
    } catch (error) {
      setDeliveries([]);
      toast.error(error instanceof Error && error.message ? error.message : t("loadFailed"));
    }
  }, [branchId, registerId, t]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const takeIn = async (key: string, ids: string[]) => {
    if (!registerId || busy) return;
    setBusy(key);
    try {
      const { results } = await deliveryApi.handIn({ registerId, ids });
      const done = results.filter((result) => result.ok);
      const refused = results.filter((result): result is Extract<typeof result, { ok: false }> => !result.ok);
      if (done.length > 0) toast.success(t("takenIn", { count: done.length }));
      for (const result of refused) toast.error(result.message);
      onTakenIn?.();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("failed"));
    } finally {
      setBusy(null);
      void load();
    }
  };

  const groups = heldByRider(deliveries ?? []);
  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-deliveries-hand-in="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{registerId ? t("description") : t("noRegister")}</DialogDescription>
        </DialogHeader>
        {deliveries === null ? (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        ) : (
          <ul className="space-y-3">
            {groups.map((group) => {
              const key = group.riderId ?? "none";
              return (
                <li key={key} className="rounded-xl border p-3" data-hand-in-rider={key}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold">{group.riderName ?? t("noRider")}</p>
                    <Button type="button" size="sm" disabled={!registerId || busy !== null} loading={busy === key} onClick={() => void takeIn(key, group.deliveries.map((delivery) => delivery.id))}>
                      {t("takeIn")}
                    </Button>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{group.byMethod.map(({ method, amount }) => `${t.has(`methods.${method}`) ? t(`methods.${method}`) : method}: ${formatPrice(amount)}`).join(" · ")}</p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {group.deliveries.map((delivery) => (
                      <li key={delivery.id} className="flex justify-between gap-2">
                        <span className="truncate">{delivery.label}</span>
                        <span className="tabular-nums">{formatPrice(Number(delivery.collectedAmount ?? 0))}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
