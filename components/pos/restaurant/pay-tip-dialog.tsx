"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * rst-t3 (Posmic RST15, D-549 checkout tip chips): the tip on top of a tab's bill: one of Settings → Restaurant's
 * percentages of the bill, or an amount typed. The payment then charges the bill and the tip; the tip is owed to the
 * tab's waiter. No tip clears it.
 */
export function PayTipDialog({
  open,
  billTotal,
  presets,
  current,
  formatPrice,
  onClose,
  onApply,
}: {
  open: boolean;
  billTotal: number;
  presets: number[];
  current: number;
  formatPrice: (amount: number) => string;
  onClose: () => void;
  onApply: (tip: number) => void;
}) {
  const t = useTranslations("restaurant.till.tip");
  const [amount, setAmount] = useState("");
  useEffect(() => {
    if (open) setAmount(current > 0 ? String(current) : "");
  }, [open, current]);
  const typed = Number(amount);
  const valid = amount === "" || (Number.isFinite(typed) && typed >= 0 && typed <= billTotal * 5);
  const ofPercent = (percent: number) => Math.round(billTotal * percent) / 100;

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-sm" data-pay-tip="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description", { bill: formatPrice(billTotal) })}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {presets.map((percent) => {
            const value = ofPercent(percent);
            return (
              <Button
                key={percent}
                type="button"
                variant="outline"
                className={cn("h-14 flex-col gap-0", Number(amount) === value && "border-primary bg-primary/10")}
                onClick={() => setAmount(String(value))}
                data-tip-preset={percent}
              >
                <span className="font-semibold">{percent}%</span>
                <span className="text-caption text-ink-2 tabular-nums">{formatPrice(value)}</span>
              </Button>
            );
          })}
        </div>
        <label className="space-y-1 text-small">
          <span className="font-medium">{t("amount")}</span>
          <Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))} className="tabular-nums" data-tip-amount="" />
        </label>
        {!valid ? <p className="text-caption text-status-danger-ink">{t("tooMuch")}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { onApply(0); onClose(); }}>
            {t("none")}
          </Button>
          <Button type="button" disabled={!valid} onClick={() => { onApply(amount === "" ? 0 : Math.round(typed * 100) / 100); onClose(); }} data-tip-apply="">
            {t("apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
