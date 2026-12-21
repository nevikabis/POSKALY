"use client";

import { useCallback, useEffect, useState } from "react";
import { Bike } from "@/components/icons/i/bike";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MapPin } from "@/components/icons/i/map-pin";
import { Phone } from "@/components/icons/i/phone";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { useFormatter, useTranslations } from "next-intl";
import { PageShell } from "@/components/common/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { deliveryApi, riderSteps, type Delivery } from "@/lib/restaurant/delivery-view";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { RestaurantPageHeader } from "../restaurant-page-header";

/** How often a rider's list is read again (a new delivery given to them, the food ready). */
const REFRESH_MS = 20_000;
/** The ways a rider may say they collected; the server takes those Settings → Payments switches on. */
const METHODS = ["cash", "card", "bank", "bkash", "nagad", "manual"] as const;

type Holding = { method: string; amount: number; count: number };

const messageOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * rst-t4 (posmic my-deliveries.tsx, CG-35 D-469): My deliveries (`/restaurant/my-deliveries`, `restaurant.deliver`), a
 * rider's own page, made for a phone: the deliveries given to them (the address with a map link, the phone to call, the
 * note, what to collect), each marked picked up, delivered (how the money was collected: cash by default) or failed with a
 * reason; and what they hold to hand in at a till. No money moves here: the till takes it in.
 */
export function MyDeliveries() {
  const t = useTranslations("restaurant.myDeliveries");
  const format = useFormatter();
  const formatPrice = useCurrencyFormatter();
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [holding, setHolding] = useState<Holding[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [delivering, setDelivering] = useState<Delivery | null>(null);
  const [failing, setFailing] = useState<Delivery | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await deliveryApi.mine();
      setDeliveries(answer.deliveries);
      setHolding(answer.holding);
    } catch (error) {
      toast.error(messageOf(error, t("loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const move = async (delivery: Delivery, to: "out_for_delivery" | "delivered" | "failed", extra: { method?: string; reason?: string } = {}) => {
    if (busy) return;
    setBusy(delivery.id);
    try {
      await deliveryApi.move(delivery.id, { version: delivery.version, to, ...extra });
    } catch (error) {
      toast.error(messageOf(error, t("moveFailed")));
    } finally {
      setBusy(null);
      void load();
    }
  };

  const methodName = (method: string) => (t.has(`methods.${method}`) ? t(`methods.${method}`) : method);
  const inHand = (deliveries ?? []).filter((delivery) => delivery.status !== "delivered");

  return (
    <PageShell data-my-deliveries="">
      <RestaurantPageHeader
        title={t("title")}
        description={t("description")}
        secondary={[
          <IconButton key="refresh" label={t("refresh")} variant="secondary" onClick={() => void load()}>
            <RefreshCw />
          </IconButton>,
        ]}
      />
      {holding.length > 0 ? (
        <section className="rounded-card border border-status-warning-line bg-status-warning-soft p-4" data-my-deliveries-holding="">
          <h2 className="font-semibold">{t("holding")}</h2>
          <p className="mt-1 text-sm">{holding.map((held) => `${methodName(held.method)}: ${formatPrice(held.amount)} (${t("orders", { count: held.count })})`).join(" · ")}</p>
          <p className="mt-1 text-caption text-ink-3">{t("holdingHint")}</p>
        </section>
      ) : null}
      {deliveries === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="size-6 animate-spin text-ink-3" />
        </div>
      ) : inHand.length === 0 ? (
        <div className="rounded-card border border-border bg-card p-8 text-center shadow-card">
          <Bike className="mx-auto mb-3 size-8 text-ink-3" />
          <p className="font-medium">{t("empty")}</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {inHand.map((delivery) => (
            <li key={delivery.id} className="space-y-2 rounded-card bg-card p-4 shadow-card" data-my-delivery={delivery.id} data-status={delivery.status}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{delivery.name}</p>
                  <p className="text-caption text-ink-3">
                    {t(`statuses.${delivery.status}`)}
                    {delivery.scheduledFor ? ` · ${format.dateTime(new Date(delivery.scheduledFor), { hour: "2-digit", minute: "2-digit" })}` : ""}
                  </p>
                </div>
                <Badge variant={delivery.saleId ? "success" : "warning"}>{delivery.saleId ? t("paid") : t("collect", { amount: formatPrice(delivery.collect ?? delivery.subtotal) })}</Badge>
              </div>
              {delivery.address ? (
                <a className="flex items-start gap-1.5 text-sm text-ink-2 underline-offset-2 hover:underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(delivery.address)}`} target="_blank" rel="noreferrer">
                  <MapPin className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {delivery.address}
                    {delivery.landmark ? ` · ${delivery.landmark}` : ""}
                  </span>
                </a>
              ) : null}
              {delivery.phone ? (
                <a className="flex items-center gap-1.5 text-sm text-ink-2" href={`tel:${delivery.phone}`}>
                  <Phone className="size-4" />
                  {delivery.phone}
                </a>
              ) : null}
              {delivery.note ? <p className="text-sm text-ink-3">{delivery.note}</p> : null}
              <div className="flex flex-wrap gap-2">
                {riderSteps(delivery).map((step) => (
                  <Button
                    key={step}
                    type="button"
                    variant={step === "failed" ? "secondary" : "default"}
                    disabled={busy !== null}
                    loading={busy === delivery.id}
                    onClick={() => {
                      if (step === "delivered" && !delivery.saleId) setDelivering(delivery);
                      else if (step === "failed") setFailing(delivery);
                      else void move(delivery, step);
                    }}
                    data-my-delivery-step={step}
                  >
                    {t(`steps.${step}`)}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <DeliveredDialog
        delivery={delivering}
        amount={delivering ? formatPrice(delivering.collect ?? delivering.subtotal) : ""}
        methodName={methodName}
        onCancel={() => setDelivering(null)}
        onConfirm={(method) => {
          const delivery = delivering;
          setDelivering(null);
          if (delivery) void move(delivery, "delivered", { method });
        }}
      />
      <FailedDialog
        delivery={failing}
        onCancel={() => setFailing(null)}
        onConfirm={(reason) => {
          const delivery = failing;
          setFailing(null);
          if (delivery) void move(delivery, "failed", { reason });
        }}
      />
    </PageShell>
  );
}

function DeliveredDialog({ delivery, amount, methodName, onCancel, onConfirm }: { delivery: Delivery | null; amount: string; methodName: (method: string) => string; onCancel: () => void; onConfirm: (method: string) => void }) {
  const t = useTranslations("restaurant.myDeliveries.delivered");
  const [method, setMethod] = useState<string>("cash");
  useEffect(() => setMethod("cash"), [delivery]);
  return (
    <Dialog open={delivery !== null} onOpenChange={(open) => (!open ? onCancel() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title", { name: delivery?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("description", { amount })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="delivered-method">{t("method")}</Label>
          <NativeSelect id="delivered-method" value={method} onChange={(event) => setMethod(event.target.value)}>
            {METHODS.map((each) => (
              <option key={each} value={each}>
                {methodName(each)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("back")}
          </Button>
          <Button type="button" onClick={() => onConfirm(method)}>
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FailedDialog({ delivery, onCancel, onConfirm }: { delivery: Delivery | null; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const t = useTranslations("restaurant.myDeliveries.failed");
  const [reason, setReason] = useState("");
  useEffect(() => setReason(""), [delivery]);
  return (
    <Dialog open={delivery !== null} onOpenChange={(open) => (!open ? onCancel() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title", { name: delivery?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="failed-reason">{t("reason")}</Label>
          <Textarea id="failed-reason" rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("back")}
          </Button>
          <Button type="button" variant="destructive" disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
