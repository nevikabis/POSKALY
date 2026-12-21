"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { takeDownBody } from "./take-down-rules";

/**
 * BT Wave 3 Lane H6 (D-790): a room's equipment taken down straight from the Out of order screen: a maintenance ticket with a
 * downtime from now (Lane S's `POST /api/v1/asset-maintenance/tickets` with `takeDown`, `inventory.maintenance`). The shared
 * maintenance's downtime hook (H3's room-downtime.ts) then takes the room out of order, or refuses over booked nights with the
 * bookings noted (the block's "Try again" on this screen).
 */
export function TakeDownButton({ asset, roomNumber, onDone }: { asset: { assetId: string; assetName: string }; roomNumber: string; onDone: () => void }) {
  const t = useFallbackTranslator(useTranslations());
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await native(api.POST("/api/asset-maintenance/tickets", { body: takeDownBody(asset, roomNumber, problem) } as never));
      toast.success(t("hotelOps.outOfOrder.takenDown", "Ticket opened with a downtime: the room goes out of order unless a booking holds tonight"));
      setOpen(false);
      setProblem("");
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.saveFailed", "Could not save")));
    } finally {
      setBusy(false);
    }
  };
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t("hotelOps.outOfOrder.takeDown", "Take down")}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Input className="h-8 w-64" aria-label={t("hotelOps.outOfOrder.problem", "What is wrong")} placeholder={t("hotelOps.outOfOrder.problem", "What is wrong")} value={problem} onChange={(event) => setProblem(event.target.value)} maxLength={2000} />
      <Button size="sm" disabled={busy || !problem.trim()} onClick={() => void submit()}>
        {t("hotelOps.outOfOrder.takeDownConfirm", "Open ticket and take down")}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        {t("hotelOps.cancel", "Cancel")}
      </Button>
    </span>
  );
}
