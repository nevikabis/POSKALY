"use client";

import { useEffect, useMemo, useState } from "react";
import { useNow } from "@/hooks/use-now";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { deliveryApi, deliveryBody, deliveryProblems, EMPTY_DELIVERY_DRAFT, type DeliveryDraft } from "@/lib/restaurant/delivery-view";
import { cn } from "@/lib/utils";

const newKey = () => `dlv${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/**
 * rst-t4 (posmic delivery-order-dialog.tsx, CG-35 D-469): the till's delivery order (or a pickup taken ahead): who it is
 * for, the phone the rider calls, the address and a landmark, the delivery's own fee, a note, and as soon as possible or
 * for a time. It opens the order's tab with no items; the till then opens it on Add items (`onTaken`), and its Send goes
 * to the kitchen as any tab's (an order for later's items wait for its time).
 */
export function DeliveryOrderDialog({ open, branchId, registerId, onClose, onTaken }: { open: boolean; branchId: string; registerId: string | null; onClose: () => void; onTaken: (tabId: string) => void }) {
  const t = useTranslations("restaurant.deliveries.form");
  const [draft, setDraft] = useState<DeliveryDraft>(EMPTY_DELIVERY_DRAFT);
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(EMPTY_DELIVERY_DRAFT);
    setKey(newKey());
    setTried(false);
  }, [open]);

  const now = useNow(30_000);
  const problems = useMemo(() => deliveryProblems(draft, now), [draft, now]);
  const set = <K extends keyof DeliveryDraft>(field: K, value: DeliveryDraft[K]) => setDraft((current) => ({ ...current, [field]: value }));
  const problem = (field: keyof DeliveryDraft) => (tried && problems[field] ? <p className="text-sm text-destructive">{t(`problems.${problems[field]}`)}</p> : null);

  const submit = async () => {
    setTried(true);
    if (Object.keys(problems).length > 0 || busy) return;
    setBusy(true);
    try {
      const { delivery } = await deliveryApi.create(deliveryBody(draft, { locationId: branchId, registerId }, key), registerId);
      toast.success(t("taken", { name: delivery.name }));
      onTaken(delivery.id);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("failed"));
    } finally {
      setBusy(false);
    }
  };

  const delivery = draft.kind === "delivery";
  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-delivery-order-dialog="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("kind")}>
            {(["delivery", "pickup"] as const).map((kind) => (
              <Button key={kind} type="button" role="radio" aria-checked={draft.kind === kind} variant={draft.kind === kind ? "strong" : "secondary"} onClick={() => set("kind", kind)} data-delivery-kind={kind}>
                {t(`kinds.${kind}`)}
              </Button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dlv-name">{t("name")}</Label>
            <Input id="dlv-name" value={draft.name} maxLength={80} onChange={(event) => set("name", event.target.value)} autoComplete="off" />
            {problem("name")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dlv-phone">{t("phone")}</Label>
            <Input id="dlv-phone" type="tel" value={draft.phone} maxLength={30} onChange={(event) => set("phone", event.target.value)} autoComplete="off" />
            {problem("phone")}
          </div>
          {delivery ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="dlv-address">{t("address")}</Label>
                <Textarea id="dlv-address" rows={2} value={draft.address} maxLength={500} onChange={(event) => set("address", event.target.value)} />
                {problem("address")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="dlv-landmark">{t("landmark")}</Label>
                <Input id="dlv-landmark" value={draft.landmark} maxLength={200} onChange={(event) => set("landmark", event.target.value)} />
                {problem("landmark")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="dlv-fee">{t("fee")}</Label>
                <Input id="dlv-fee" inputMode="decimal" value={draft.fee} onChange={(event) => set("fee", event.target.value)} placeholder="0" />
                {problem("fee")}
              </div>
            </>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="dlv-note">{t("note")}</Label>
            <Textarea id="dlv-note" rows={2} value={draft.note} maxLength={500} onChange={(event) => set("note", event.target.value)} />
            {problem("note")}
          </div>
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("when")}>
              {(["asap", "later"] as const).map((when) => (
                <Button key={when} type="button" role="radio" aria-checked={draft.when === when} variant={draft.when === when ? "strong" : "secondary"} onClick={() => set("when", when)} data-delivery-when={when}>
                  {t(`whens.${when}`)}
                </Button>
              ))}
            </div>
            {draft.when === "later" ? (
              <div className={cn("space-y-1.5")}>
                <Label htmlFor="dlv-at">{t("at")}</Label>
                <Input id="dlv-at" type="datetime-local" value={draft.at} onChange={(event) => set("at", event.target.value)} />
                {problem("at")}
              </div>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} loading={busy} disabled={busy} data-delivery-take="">
            {t("take")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
