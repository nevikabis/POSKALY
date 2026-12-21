"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, cPost, fmtQty, fromLocalInput, num, requestKey, toLocalInput, type Availability, type PickerItem, type SessionLogistics } from "./logistics-api";
import { MomentField } from "@/components/common/moment-field";

/**
 * BT Catering C4 (D-808): allocate equipment to a session. Pick a stock item of the event's branch, a quantity and the window
 * (the session's default); what is free for that window is shown as it is typed (on hand less what overlapping events hold,
 * and who holds it). More than is free needs `catering.logistics` and a reason; without it the server refuses (409).
 */
export function AllocateDialog({ session, locationId, canOverride, onClose, onDone }: { session: SessionLogistics; locationId: string; canOverride: boolean; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("catering.c4.logistics.allocate");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<PickerItem[]>([]);
  const [item, setItem] = useState<PickerItem | null>(null);
  const [qty, setQty] = useState("1");
  const [outAt, setOutAt] = useState(toLocalInput(session.defaultOutAt));
  const [dueBackAt, setDueBackAt] = useState(toLocalInput(session.defaultDueBackAt));
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useMemo(() => requestKey(), []);

  useEffect(() => {
    const timer = setTimeout(() => {
      cGet<{ items: PickerItem[] }>("/logistics/equipment/picker", { locationId, q })
        .then((answer) => setItems(answer.items))
        .catch(() => setItems([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [locationId, q]);

  useEffect(() => {
    const out = fromLocalInput(outAt);
    const back = fromLocalInput(dueBackAt);
    if (!item || !out || !back) {
      setAvailability(null);
      return;
    }
    let live = true;
    cGet<Availability>("/logistics/equipment/availability", { productId: item.productId, variantId: item.variantId, locationId, outAt: out, dueBackAt: back })
      .then((answer) => live && setAvailability(answer))
      .catch(() => live && setAvailability(null));
    return () => {
      live = false;
    };
  }, [item, locationId, outAt, dueBackAt]);

  const over = availability !== null && num(qty) > num(availability.available);

  const save = async () => {
    if (!item) return;
    setBusy(true);
    try {
      await cPost("/logistics/allocations", {
        sessionId: session.id,
        productId: item.productId,
        variantId: item.variantId,
        qty: num(qty),
        outAt: fromLocalInput(outAt),
        dueBackAt: fromLocalInput(dueBackAt),
        overrideReason: over ? reason.trim() || null : null,
        note: note.trim() || null,
        requestKey: key,
      });
      toast.success(t("done"));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-lg" data-testid="catering-allocate">
        <DialogHeader>
          <DialogTitle>{t("title", { session: session.name })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <div className="space-y-1">
            <Label>{t("item")}</Label>
            <Input value={q} placeholder={t("search")} onChange={(event) => setQ(event.target.value)} />
            <div className="max-h-40 overflow-y-auto rounded-control border border-border">
              {items.length === 0 ? <p className="p-2 text-ink-3">{t("noItems")}</p> : null}
              {items.map((option) => {
                const picked = item?.productId === option.productId && item?.variantId === option.variantId;
                return (
                  <Button
                    key={`${option.productId}:${option.variantId ?? ""}`}
                    type="button"
                    variant="ghost"
                    aria-pressed={picked}
                    className={`h-auto w-full justify-between rounded-none px-2 py-1 text-start font-normal ${picked ? "bg-accent font-medium" : ""}`}
                    onClick={() => setItem(option)}
                  >
                    <span>
                      {option.name}
                      {option.sku ? <span className="ms-2 text-ink-3">{option.sku}</span> : null}
                    </span>
                    <span className="tabular-nums text-ink-3">{t("onHand", { qty: fmtQty(option.onHand) })}</span>
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="grid gap-3">
            <div className="space-y-1">
              <Label>{t("qty")}</Label>
              <Input type="number" min="0" step="any" value={qty} onChange={(event) => setQty(event.target.value)} />
            </div>
            <MomentField id="allocate-out-at" label={t("outAt")} value={outAt} onChange={setOutAt} />
            <MomentField id="allocate-due-back-at" label={t("dueBackAt")} value={dueBackAt} onChange={setDueBackAt} />
          </div>
          {availability ? (
            <div className={`rounded-control border p-2 ${over ? "border-status-warning-line bg-status-warning-soft" : "border-border"}`}>
              <p className="tabular-nums">{t("figures", { onHand: fmtQty(availability.onHand), held: fmtQty(availability.heldElsewhere), available: fmtQty(availability.available) })}</p>
              {availability.holders.length > 0 ? (
                <ul className="mt-1 list-disc ps-5 text-ink-3">
                  {availability.holders.map((holder) => (
                    <li key={holder.allocationId}>{t("holder", { event: holder.eventNumber ?? "—", session: holder.sessionName ?? "—", qty: fmtQty(holder.outstanding) })}</li>
                  ))}
                </ul>
              ) : null}
              {over ? <p className="mt-1 font-medium">{canOverride ? t("overHint") : t("overRefused")}</p> : null}
            </div>
          ) : null}
          {over && canOverride ? (
            <div className="space-y-1">
              <Label>{t("reason")}</Label>
              <Textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} />
            </div>
          ) : null}
          <div className="space-y-1">
            <Label>{t("note")}</Label>
            <Input value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button disabled={busy || !item || num(qty) <= 0 || (over && (!canOverride || !reason.trim()))} onClick={() => void save()}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
