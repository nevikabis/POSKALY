"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Bike } from "@/components/icons/i/bike";
import { Clock } from "@/components/icons/i/clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MapPin } from "@/components/icons/i/map-pin";
import { Phone } from "@/components/icons/i/phone";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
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
import { BOARD_COLUMNS, boardColumns, deliveryApi, floorSteps, isLate, minutesInHand, type BoardColumn, type Delivery, type FloorStep, type Rider } from "@/lib/restaurant/delivery-view";
import type { BranchChoice } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { NoBranch, RestaurantPageHeader } from "../restaurant-page-header";

/** How often the board is read again (another device's step, the minutes in hand). */
const REFRESH_MS = 15_000;

const messageOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * rst-t4 (posmic deliveries-board.tsx, CG-35 D-469): Restaurant → Deliveries (`/restaurant/deliveries`, `restaurant.tables`):
 * a branch's delivery orders and pickups taken ahead, a column per status (for later, taken, in the kitchen, ready, on the
 * way, and those closed today), each with who and where, its times, its rider and whether it is paid. The floor gives an
 * order its rider and moves it on; an order for later is sent to the kitchen sooner. Orders are taken at the till (New
 * order → Delivery); a rider marks their own on My deliveries. Read again every few seconds.
 */
export function DeliveriesBoard({ branches, branch }: { branches: readonly BranchChoice[]; branch: BranchChoice | null }) {
  const t = useTranslations("restaurant.deliveries");
  const [deliveries, setDeliveries] = useState<Delivery[] | null>(null);
  const [riders, setRiders] = useState<Rider[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Delivery | null>(null);

  const load = useCallback(async () => {
    if (!branch) return;
    try {
      setDeliveries((await deliveryApi.board(branch.id)).deliveries);
      setNow(Date.now());
    } catch (error) {
      toast.error(messageOf(error, t("loadFailed")));
    }
  }, [branch, t]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!branch) return;
    deliveryApi
      .riders(branch.id)
      .then((answer) => setRiders(answer.riders))
      .catch(() => setRiders([]));
  }, [branch]);

  const columns = useMemo(() => boardColumns(deliveries ?? []), [deliveries]);

  const act = async (delivery: Delivery, run: () => Promise<unknown>, failed: string) => {
    if (busy) return;
    setBusy(delivery.id);
    try {
      await run();
    } catch (error) {
      toast.error(messageOf(error, failed));
    } finally {
      setBusy(null);
      void load();
    }
  };

  const move = (delivery: Delivery, to: Exclude<FloorStep, "fire">, extra: { reason?: string; riderId?: string | null } = {}) =>
    act(delivery, () => deliveryApi.move(delivery.id, { version: delivery.version, to, ...extra }), t("moveFailed"));
  const assign = (delivery: Delivery, riderId: string | null) => act(delivery, () => deliveryApi.assign(delivery.id, delivery.version, riderId), t("riderFailed"));
  const fire = (delivery: Delivery) =>
    act(
      delivery,
      async () => {
        await deliveryApi.fire(delivery.id, null);
        toast.success(t("fired", { name: delivery.name }));
      },
      t("fireFailed"),
    );

  const header = (
    <RestaurantPageHeader
      title={t("title")}
      description={t("description")}
      branches={branches}
      branch={branch}
      secondary={[
        <IconButton key="refresh" label={t("refresh")} variant="secondary" onClick={() => void load()} data-deliveries-refresh="">
          <RefreshCw />
        </IconButton>,
      ]}
    />
  );
  if (!branch) {
    return (
      <PageShell>
        {header}
        <NoBranch />
      </PageShell>
    );
  }

  return (
    <PageShell data-deliveries-board={branch.id}>
      {header}
      {deliveries === null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="size-6 animate-spin text-ink-3" />
        </div>
      ) : deliveries.length === 0 ? (
        <div className="rounded-card border border-border bg-card p-8 text-center shadow-card" data-deliveries-empty="">
          <Bike className="mx-auto mb-3 size-8 text-ink-3" />
          <p className="font-medium">{t("empty")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("emptyHow")}</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          {BOARD_COLUMNS.map((column) => (
            <BoardColumnCard key={column} column={column} count={columns[column].length}>
              {columns[column].map((delivery) => (
                <DeliveryCard
                  key={delivery.id}
                  delivery={delivery}
                  now={now}
                  riders={riders}
                  busy={busy === delivery.id}
                  onAssign={(riderId) => void assign(delivery, riderId)}
                  onStep={(step, riderId) => {
                    if (step === "fire") void fire(delivery);
                    else if (step === "cancelled") setCancelling(delivery);
                    else void move(delivery, step, step === "out_for_delivery" && riderId ? { riderId } : {});
                  }}
                />
              ))}
            </BoardColumnCard>
          ))}
        </div>
      )}
      <CancelDialog
        delivery={cancelling}
        onCancel={() => setCancelling(null)}
        onConfirm={(reason) => {
          const delivery = cancelling;
          setCancelling(null);
          if (delivery) void move(delivery, "cancelled", { reason });
        }}
      />
    </PageShell>
  );
}

function BoardColumnCard({ column, count, children }: { column: BoardColumn; count: number; children: ReactNode }) {
  const t = useTranslations("restaurant.deliveries");
  return (
    <section className="flex min-h-40 min-w-0 flex-col gap-2 rounded-card bg-subtle p-3" data-deliveries-column={column}>
      <div className="flex items-center gap-2 px-1">
        <h2 className="text-small font-semibold text-ink">{t(`columns.${column}`)}</h2>
        <Badge variant="neutral" className="ms-auto">
          {count}
        </Badge>
      </div>
      <div className="flex flex-1 flex-col gap-2">{count === 0 ? <p className="py-4 text-center text-caption text-ink-3">{t("columnEmpty")}</p> : children}</div>
    </section>
  );
}

/** One order on the board: who and where, its times, its rider and payment, and the steps it may take. */
export function DeliveryCard({
  delivery,
  now,
  riders,
  busy,
  onAssign,
  onStep,
}: {
  delivery: Delivery;
  now: number;
  riders: readonly Rider[];
  busy: boolean;
  onAssign: (riderId: string | null) => void;
  onStep: (step: FloorStep, riderId?: string | null) => void;
}) {
  const t = useTranslations("restaurant.deliveries");
  const format = useFormatter();
  const formatPrice = useCurrencyFormatter();
  const [rider, setRider] = useState<string>(delivery.riderId ?? "");
  useEffect(() => setRider(delivery.riderId ?? ""), [delivery.riderId]);
  const steps = floorSteps(delivery);
  const late = isLate(delivery, now);
  const minutes = minutesInHand(delivery, now);
  const time = (at: string) => format.dateTime(new Date(at), { hour: "2-digit", minute: "2-digit" });
  const closed = delivery.status === "delivered" || delivery.status === "failed" || delivery.status === "cancelled";
  const paid = delivery.saleId !== null;
  return (
    <article
      className={cn("space-y-2 rounded-card border border-transparent bg-card p-3 text-small shadow-card", late && "border-status-warning-line", delivery.status === "failed" && "border-status-danger-line")}
      data-delivery={delivery.id}
      data-status={delivery.status}
      data-kind={delivery.kind}
    >
      <div className="flex items-start gap-2">
        {delivery.kind === "delivery" ? <Bike className="mt-0.5 size-4 shrink-0 text-ink-3" /> : <ShoppingBag className="mt-0.5 size-4 shrink-0 text-ink-3" />}
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{delivery.name}</p>
          <p className="text-caption text-ink-3">
            {t(`kinds.${delivery.kind}`)} · {t("items", { count: delivery.itemCount })} · {formatPrice(Number(delivery.saleTotal ?? delivery.subtotal))}
          </p>
        </div>
        <Badge variant={paid ? "success" : delivery.collectedMethod ? "warning" : "neutral"}>{paid ? t("paid") : delivery.collectedMethod ? t("collected") : t("unpaid")}</Badge>
      </div>
      {delivery.phone ? (
        <p className="flex items-center gap-1.5 text-caption text-ink-2">
          <Phone className="size-3.5" />
          <a href={`tel:${delivery.phone}`}>{delivery.phone}</a>
        </p>
      ) : null}
      {delivery.address ? (
        <p className="flex items-start gap-1.5 text-caption text-ink-2">
          <MapPin className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {delivery.address}
            {delivery.landmark ? ` · ${delivery.landmark}` : ""}
          </span>
        </p>
      ) : null}
      {delivery.deliveryFee !== null ? <p className="text-caption text-ink-2">{t("fee", { amount: formatPrice(delivery.deliveryFee) })}</p> : null}
      {delivery.note ? <p className="text-caption text-ink-3">{delivery.note}</p> : null}
      <p className="flex items-center gap-1.5 text-caption text-ink-3">
        <Clock className="size-3.5" />
        {delivery.scheduledFor ? t("for", { time: time(delivery.scheduledFor) }) : t("asap")}
        {minutes !== null && !closed ? ` · ${t("minutes", { count: minutes })}` : ""}
      </p>
      {delivery.status === "failed" && delivery.failReason ? <p className="text-caption text-status-danger-ink">{delivery.failReason}</p> : null}
      {delivery.status === "cancelled" && delivery.cancelReason ? <p className="text-caption text-ink-3">{delivery.cancelReason}</p> : null}
      {delivery.kind === "delivery" && !closed ? (
        <div className="space-y-1">
          <Label htmlFor={`rider-${delivery.id}`} className="text-caption">
            {t("rider")}
          </Label>
          <NativeSelect
            id={`rider-${delivery.id}`}
            value={rider}
            disabled={busy}
            onChange={(event) => {
              setRider(event.target.value);
              if (delivery.status !== "out_for_delivery") onAssign(event.target.value || null);
            }}
          >
            <option value="">{t("noRider")}</option>
            {riders.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : delivery.riderName ? (
        <p className="text-caption text-ink-2">{t("riderIs", { name: delivery.riderName })}</p>
      ) : null}
      {steps.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {steps.map((step) => (
            <Button key={step} type="button" size="sm" variant={step === "cancelled" ? "ghost" : "secondary"} disabled={busy} onClick={() => onStep(step, rider || null)} data-delivery-step={step}>
              {t(`steps.${step}`)}
            </Button>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function CancelDialog({ delivery, onCancel, onConfirm }: { delivery: Delivery | null; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const t = useTranslations("restaurant.deliveries.cancel");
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
          <Label htmlFor="delivery-cancel-reason">{t("reason")}</Label>
          <Textarea id="delivery-cancel-reason" rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("keep")}
          </Button>
          <Button type="button" variant="destructive" disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
