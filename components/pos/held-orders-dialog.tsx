"use client";

import { useFormatter, useTranslations } from "next-intl";
import { X } from "@/components/icons/i/x";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Clock } from "@/components/icons/i/clock";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Store } from "@/components/icons/i/store";
import { Button } from "@/components/ui/button";
import type { HeldOrder } from "@/lib/pos/held-orders";

interface POSHeldOrdersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  heldOrders: HeldOrder[];
  onResume: (order: HeldOrder) => void;
  onDelete: (id: string) => void;
  formatPrice: (value: number) => string;
  resumingId?: string | null;
  /** The register these holds belong to. */
  registerName?: string | null;
}

function itemCount(order: HeldOrder): number {
  return order.cart.reduce((sum, item) => sum + (item.quantity || 0), 0);
}

function orderSubtotal(order: HeldOrder): number {
  return order.cart.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 0), 0);
}

/** The parked sales of this register (main-app's held-orders-dialog). */
export function POSHeldOrdersDialog({ open, onOpenChange, heldOrders, onResume, onDelete, formatPrice, resumingId, registerName }: POSHeldOrdersDialogProps) {
  const t = useTranslations("pos.held");
  const format = useFormatter();
  if (!open) return null;
  const isBusy = Boolean(resumingId);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="bg-background w-full max-w-lg rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-start justify-between px-5 pt-5 pb-2">
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
              {t("title")}
              {registerName ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                  <Store className="h-3 w-3" />
                  {registerName}
                </span>
              ) : null}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("description")}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full -mr-2 -mt-1" onClick={() => onOpenChange(false)} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-5 pb-5 pt-3">
          {heldOrders.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">{t("empty")}</div>
          ) : (
            <ul className="space-y-2">
              {heldOrders.map((order) => (
                <li key={order.id} className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card px-4 py-3">
                  <button type="button" onClick={() => onResume(order)} disabled={isBusy} className="min-w-0 flex-1 text-left disabled:opacity-60">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{order.label || t("untitled")}</span>
                      {order.customer ? (
                        <span className="truncate text-xs text-muted-foreground">· {order.customer.name}</span>
                      ) : order.isWalkIn ? (
                        <span className="text-xs text-muted-foreground">· {t("walkIn")}</span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <Clock className="h-3 w-3" />
                      <span>{format.dateTime(new Date(order.heldAt), { dateStyle: "short", timeStyle: "short" })}</span>
                      <span>·</span>
                      <span>{t("items", { count: itemCount(order) })}</span>
                      <span>·</span>
                      <span className="font-medium text-foreground">{formatPrice(orderSubtotal(order))}</span>
                    </div>
                  </button>
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={() => onResume(order)} disabled={isBusy} className="rounded-lg">
                      {resumingId === order.id ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {t("checking")}
                        </>
                      ) : (
                        t("resume")
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 rounded-full text-muted-foreground hover:text-destructive"
                      onClick={() => onDelete(order.id)}
                      disabled={isBusy}
                      aria-label={t("delete")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
