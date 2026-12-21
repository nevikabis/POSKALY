"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import type { POSCartItem } from "@/lib/pos/pos-types";

/**
 * BT port wave 1 (grocery, the shared `weights` switch; posmic BT P2): weigh a till line with its container. The cashier
 * types the gross weight read and the container's tare; the line sells the net (gross − tare) and keeps both, which
 * the server checks (lib/sales/line-weight-hooks.ts) and the receipt prints.
 */
export function POSWeighDialog({
  item,
  onOpenChange,
  onApply,
}: {
  item: POSCartItem | null;
  onOpenChange: (open: boolean) => void;
  onApply: (itemId: string, weight: { gross: number; tare: number } | null) => void;
}) {
  const t = useTranslations("pos.weights");
  const [gross, setGross] = React.useState("");
  const [tare, setTare] = React.useState("");

  useApplyOnChange([item?.id], () => {
    setGross(item?.weight ? String(item.weight.gross) : item ? String(item.quantity) : "");
    setTare(item?.weight ? String(item.weight.tare) : "0");
  });

  if (!item) return null;
  const places = Math.max(0, Math.min(6, item.unit.decimals));
  const round = (value: number) => Number(value.toFixed(places));
  const g = round(Number(gross));
  const tr = round(Number(tare || 0));
  const net = round(g - tr);
  const valid = Number.isFinite(g) && Number.isFinite(tr) && g > 0 && tr >= 0 && tr < g;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="w-full max-w-sm rounded-2xl border bg-background shadow-2xl" data-weigh-dialog="">
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div className="min-w-0 flex-1 pr-2">
            <h2 className="text-base font-semibold">{t("title")}</h2>
            <p className="truncate text-xs text-muted-foreground">{item.name}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-full" onClick={() => onOpenChange(false)} aria-label={t("title")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-3 p-5">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">
              {t("gross")} ({item.unit.symbol})
            </span>
            <Input inputMode="decimal" value={gross} onChange={(event) => setGross(event.target.value)} autoFocus />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">
              {t("tare")} ({item.unit.symbol})
            </span>
            <Input inputMode="decimal" value={tare} onChange={(event) => setTare(event.target.value)} />
          </label>
          <p className="col-span-2 text-sm">
            {t("net")}: <strong>{valid ? `${net.toFixed(places)} ${item.unit.symbol}` : "—"}</strong>
          </p>
          {!valid && gross ? <p className="col-span-2 text-xs text-destructive">{t("invalid")}</p> : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          {item.weight ? (
            <Button
              variant="ghost"
              onClick={() => {
                onApply(item.id, null);
                onOpenChange(false);
              }}
            >
              ×
            </Button>
          ) : null}
          <Button
            disabled={!valid}
            onClick={() => {
              onApply(item.id, { gross: g, tare: tr });
              onOpenChange(false);
            }}
          >
            {t("apply")}
          </Button>
        </div>
      </div>
    </div>
  );
}
