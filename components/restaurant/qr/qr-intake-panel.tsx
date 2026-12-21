"use client";

import { useCallback, useEffect, useState } from "react";
import { useNow } from "@/hooks/use-now";
import { useTranslations } from "next-intl";
import { Bell } from "@/components/icons/i/bell";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { QrCode } from "@/components/icons/i/qr-code";
import { Receipt } from "@/components/icons/i/receipt";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { TAB_REGISTER_HEADER } from "@/lib/restaurant/register-header";
import { cn } from "@/lib/utils";

/**
 * rst-t6 (posmic components/restaurant/qr/qr-intake-panel.tsx): the floor's guests at their tables: the QR orders waiting
 * for the staff (the table, how long, the lines with their options and notes, the guests' total) and the calls not yet
 * answered (a waiter, the bill). Confirm (its lines join the table's tab and go to the kitchen), Reject with a reason the
 * guests read, Answer a call. Nothing is drawn while nothing waits. `QrTableOrdersDialog` is the same for one table: a
 * tap on a table with a waiting QR order opens it instead of starting an order.
 */

const REASON_MAX = 300;

export interface QrFloorOrder {
  id: string;
  tableId: string;
  tableName: string;
  placedAt: string;
  estimatedTotal: number;
  lines: Array<{ name: string; variantLabel: string | null; qty: number; modifiers: string[]; note: string | null }>;
}

export interface QrFloorCall {
  id: string;
  tableId: string;
  tableName: string;
  kind: "waiter" | "bill" | "paid";
  raisedAt: string;
}

export interface QrFloor {
  orders: QrFloorOrder[];
  calls: QrFloorCall[];
}

const EMPTY: QrFloor = { orders: [], calls: [] };

/** The branch's QR state, read every few seconds while the floor is shown. */
export function useQrFloor(branchId: string | null, enabled = true, everyMs = 5_000): { floor: QrFloor; reload: () => void } {
  const [floor, setFloor] = useState<QrFloor>(EMPTY);
  const reload = useCallback(() => {
    if (!branchId || !enabled) return;
    apiClient
      .get<QrFloor>("/api/restaurant/qr/floor", { query: { locationId: branchId } })
      .then(setFloor)
      .catch(() => undefined);
  }, [branchId, enabled]);
  useEffect(() => {
    reload();
    if (!branchId || !enabled) return;
    const timer = window.setInterval(reload, everyMs);
    return () => window.clearInterval(timer);
  }, [branchId, enabled, everyMs, reload]);
  return { floor, reload };
}

function useDecisions(registerId: string | null, onChanged: () => void) {
  const t = useTranslations("restaurant.qr.floor");
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<QrFloorOrder | null>(null);
  const [reason, setReason] = useState("");
  const headers = registerId ? { [TAB_REGISTER_HEADER]: registerId } : undefined;

  const confirm = async (order: QrFloorOrder) => {
    setBusy(order.id);
    try {
      await apiClient.post(`/api/restaurant/qr/orders/${order.id}/confirm`, undefined, { headers });
      toast.success(t("confirmed", { table: order.tableName }));
    } catch (error) {
      toast.error(describeApiError(error, t("confirmFailed")));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const reject = async () => {
    const order = rejecting;
    const why = reason.trim();
    if (!order || !why) return;
    setBusy(order.id);
    try {
      await apiClient.post(`/api/restaurant/qr/orders/${order.id}/reject`, { reason: why }, { headers });
      toast.success(t("rejected", { table: order.tableName }));
      setRejecting(null);
      setReason("");
    } catch (error) {
      toast.error(describeApiError(error, t("rejectFailed")));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const answer = async (call: QrFloorCall) => {
    setBusy(call.id);
    try {
      await apiClient.post(`/api/restaurant/qr/calls/${call.id}/acknowledge`, undefined, { headers });
    } catch (error) {
      toast.error(describeApiError(error, t("answerFailed")));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const rejectDialog = (
    <Dialog open={rejecting !== null} onOpenChange={(open) => !open && setRejecting(null)}>
      <DialogContent className="sm:max-w-md" data-qr-reject-dialog="">
        <DialogHeader>
          <DialogTitle>{t("rejectTitle", { table: rejecting?.tableName ?? "" })}</DialogTitle>
          <DialogDescription>{t("rejectHelp")}</DialogDescription>
        </DialogHeader>
        <Textarea value={reason} maxLength={REASON_MAX} rows={3} placeholder={t("reasonPlaceholder")} onChange={(event) => setReason(event.target.value)} aria-label={t("reason")} />
        <DialogFooter>
          <Button variant="secondary" onClick={() => setRejecting(null)}>
            {t("cancel")}
          </Button>
          <Button variant="destructive" disabled={!reason.trim() || busy !== null} onClick={() => void reject()} data-qr-reject-send="">
            {t("rejectSend")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { busy, confirm, answer, setRejecting, rejectDialog };
}

function OrderCard({ order, now, canDecide, formatPrice, busy, onConfirm, onReject }: { order: QrFloorOrder; now: number; canDecide: boolean; formatPrice: (amount: number) => string; busy: string | null; onConfirm: () => void; onReject: () => void }) {
  const t = useTranslations("restaurant.qr.floor");
  const minutes = Math.max(0, Math.floor((now - new Date(order.placedAt).getTime()) / 60_000));
  return (
    <li className="rounded-lg border bg-background p-3 text-sm" data-qr-order={order.id} data-table={order.tableName}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <QrCode className="size-4" aria-hidden />
          {t("orderAt", { table: order.tableName })}
        </span>
        <span className="text-xs text-muted-foreground">{t("minutesAgo", { minutes })}</span>
      </div>
      <ul className="mt-1 space-y-0.5">
        {order.lines.map((line, index) => (
          <li key={`${line.name}:${index}`}>
            <span className="font-medium">
              {line.qty} × {line.name}
              {line.variantLabel ? ` (${line.variantLabel})` : ""}
            </span>
            {line.modifiers.length ? <span className="text-muted-foreground"> · {line.modifiers.join(", ")}</span> : null}
            {line.note ? <span className="block text-xs italic text-muted-foreground">{line.note}</span> : null}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="tabular-nums text-muted-foreground">{formatPrice(Number(order.estimatedTotal))}</span>
        {canDecide ? (
          <span className="flex gap-1.5">
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={onReject} data-qr-reject={order.id}>
              <X className="size-4" />
              {t("reject")}
            </Button>
            <Button size="sm" disabled={busy !== null} onClick={onConfirm} data-qr-confirm={order.id}>
              {busy === order.id ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
              {t("confirm")}
            </Button>
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{t("tillDecides")}</span>
        )}
      </div>
    </li>
  );
}

export function QrIntakePanel({
  floor,
  canDecide,
  registerId = null,
  formatPrice,
  onChanged,
  className,
}: {
  floor: QrFloor;
  /** `restaurant.tables` and `pos.access`: Confirm and Reject. */
  canDecide: boolean;
  registerId?: string | null;
  formatPrice: (amount: number) => string;
  onChanged: () => void;
  className?: string;
}) {
  const t = useTranslations("restaurant.qr.floor");
  const { busy, confirm, answer, setRejecting, rejectDialog } = useDecisions(registerId, onChanged);
  const now = useNow(30_000);
  if (floor.orders.length === 0 && floor.calls.length === 0) return null;
  const minutes = (at: string) => Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));
  return (
    <section className={cn("space-y-2", floor.orders.length > 0 && "rounded-lg border border-sky-300 bg-sky-50 p-3 dark:bg-sky-950", className)} aria-label={t("title")} data-qr-intake="">
      {floor.calls.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={t("callsTitle")} data-qr-calls="">
          {floor.calls.map((call) => (
            <li key={call.id} className="flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50 py-1 pe-1 ps-3 text-sm dark:bg-amber-950" data-qr-call={call.kind} data-table={call.tableName}>
              {call.kind === "bill" ? <Receipt className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
              <span>{call.kind === "bill" ? t("callBill", { table: call.tableName, minutes: minutes(call.raisedAt) }) : t("callWaiter", { table: call.tableName, minutes: minutes(call.raisedAt) })}</span>
              <Button size="sm" variant="secondary" className="h-7 rounded-full" disabled={busy === call.id} onClick={() => void answer(call)} data-qr-answer={call.id}>
                {busy === call.id ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                {t("answer")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {floor.orders.length > 0 ? (
        <>
          <h2 className="text-sm font-semibold">{t("ordersTitle", { count: floor.orders.length })}</h2>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {floor.orders.map((order) => (
              <OrderCard key={order.id} order={order} now={now} canDecide={canDecide} formatPrice={formatPrice} busy={busy} onConfirm={() => void confirm(order)} onReject={() => setRejecting(order)} />
            ))}
          </ul>
        </>
      ) : null}
      {rejectDialog}
    </section>
  );
}

/** A table's waiting QR orders, opened by a tap on the table: confirm or reject them there. */
export function QrTableOrdersDialog({
  floor,
  tableId,
  canDecide,
  registerId = null,
  formatPrice,
  onChanged,
  onClose,
}: {
  floor: QrFloor;
  tableId: string | null;
  canDecide: boolean;
  registerId?: string | null;
  formatPrice: (amount: number) => string;
  onChanged: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("restaurant.qr.floor");
  const { busy, confirm, setRejecting, rejectDialog } = useDecisions(registerId, onChanged);
  const orders = tableId ? floor.orders.filter((order) => order.tableId === tableId) : [];
  const now = useNow(30_000);
  return (
    <>
      <Dialog open={tableId !== null && orders.length > 0} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-lg" data-qr-table-orders={tableId ?? undefined}>
          <DialogHeader>
            <DialogTitle>{t("tableOrdersTitle", { table: orders[0]?.tableName ?? "" })}</DialogTitle>
            <DialogDescription>{t("tableOrdersHelp")}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {orders.map((order) => (
              <OrderCard key={order.id} order={order} now={now} canDecide={canDecide} formatPrice={formatPrice} busy={busy} onConfirm={() => void confirm(order)} onReject={() => setRejecting(order)} />
            ))}
          </ul>
        </DialogContent>
      </Dialog>
      {rejectDialog}
    </>
  );
}
