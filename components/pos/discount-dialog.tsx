"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import type { POSSaleDiscount } from "@/lib/pos/sale-math";

export type POSDiscount = POSSaleDiscount;

interface POSDiscountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subtotal: number;
  /** What the sale comes to with this discount, from the till's own engine. */
  previewTotal: (discount: POSDiscount | null) => number;
  current: POSDiscount | null;
  onApply: (discount: POSDiscount | null) => void;
  fp: (amount: number) => string;
  /** The largest share of the subtotal a discount may take (Settings → POS). */
  capPercent: number;
  /** Roles review 10: past the cap a manager approves at payment, so it is a warning, not a stop. */
  managerApproves?: boolean;
  currencySymbol: string;
}

const REASONS = ["loyalty", "damage", "staff", "price_match", "promo", "other"] as const;
const QUICK_PERCENTS = [5, 10, 15, 20];

/** The sale-wide discount (main-app's discount-dialog): type, value, a required reason, a note. */
export function POSDiscountDialog({ open, onOpenChange, subtotal, previewTotal, current, onApply, fp, capPercent, managerApproves = false, currencySymbol }: POSDiscountDialogProps) {
  const t = useTranslations("pos.discount");
  const [type, setType] = React.useState<"percent" | "amount">("percent");
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [note, setNote] = React.useState("");

  useApplyOnChange([open, current], () => {
    if (!open) return;
    setType(current?.type ?? "percent");
    setValue(current ? String(current.value) : "");
    setReason(current?.reason ?? "");
    setNote(current?.note ?? "");
  });

  const numericValue = parseFloat(value) || 0;
  const draft: POSDiscount | null = numericValue > 0 ? { type, value: numericValue, reason: reason || undefined, note: note || undefined } : null;
  const discountAmount = type === "percent" ? (subtotal * Math.min(numericValue, 100)) / 100 : Math.min(numericValue, subtotal);
  const overCap = subtotal > 0 && discountAmount > (subtotal * capPercent) / 100 + 0.000001;
  const needsReason = numericValue > 0 && !reason;

  const handleApply = () => {
    onApply(draft);
    onOpenChange(false);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="bg-background w-full max-w-md rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => onOpenChange(false)} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="space-y-5 p-5">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {(["percent", "amount"] as const).map((candidate) => (
              <button
                key={candidate}
                type="button"
                onClick={() => setType(candidate)}
                className={cn(
                  "rounded-lg px-3 py-2 text-sm font-medium transition-all",
                  type === candidate ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(candidate === "percent" ? "percentOff" : "amountOff")}
              </button>
            ))}
          </div>
          {type === "percent" ? (
            <div className="grid grid-cols-4 gap-2">
              {QUICK_PERCENTS.filter((p) => managerApproves || p <= capPercent).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setType("percent");
                    setValue(String(p));
                  }}
                  className={cn(
                    "h-10 rounded-xl border text-sm font-medium transition-all",
                    numericValue === p && type === "percent" ? "border-action bg-action-soft text-action-ink" : "border-border/60 hover:border-primary/50 hover:bg-primary/5",
                  )}
                >
                  {p}%
                </button>
              ))}
            </div>
          ) : null}
          <div>
            <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-discount-value">
              {type === "percent" ? t("percentOff") : t("amountOff")}
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-sm font-medium text-muted-foreground">{type === "percent" ? "%" : currencySymbol}</span>
              <Input
                id="pos-discount-value"
                type="number"
                min={0}
                step={type === "percent" ? "1" : "0.01"}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={type === "percent" ? "10" : "0.00"}
                className="h-11 rounded-xl ps-9 text-sm"
                autoFocus
              />
            </div>
            {overCap ? (
              managerApproves ? (
                <p className="mt-1.5 text-xs text-status-warning-ink">{t("overCapManager", { percent: capPercent })}</p>
              ) : (
                <p className="mt-1.5 text-xs text-destructive">{t("overCap", { percent: capPercent })}</p>
              )
            ) : null}
          </div>
          <div className="rounded-xl bg-muted/40 px-4 py-3">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t("newTotal")}</span>
              <span className="text-base font-semibold tabular-nums">{fp(previewTotal(draft))}</span>
            </div>
            {discountAmount > 0 ? (
              <div className="mt-1 text-xs text-muted-foreground">{t("youSave", { amount: fp(discountAmount) })}</div>
            ) : null}
          </div>
          <div>
            <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-discount-reason">
              {t("reason")}
            </label>
            <NativeSelect
              id="pos-discount-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="h-11 w-full rounded-xl bg-background"
            >
              <option value="">{t("chooseReason")}</option>
              {REASONS.map((code) => (
                <option key={code} value={code}>
                  {t(`reasons.${code}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div>
            <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-discount-note">
              {t("note")}
            </label>
            <Input id="pos-discount-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("notePlaceholder")} className="h-11 rounded-xl text-sm" />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          {current ? (
            <Button
              variant="ghost"
              onClick={() => {
                onApply(null);
                onOpenChange(false);
              }}
              className="rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {t("remove")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="rounded-xl">
            {t("cancel")}
          </Button>
          <Button variant="strong" onClick={handleApply} disabled={needsReason || (overCap && !managerApproves)} title={needsReason ? t("reasonRequired") : undefined} className="rounded-xl px-5">
            <Check className="me-1 h-4 w-4" />
            {t("apply")}
          </Button>
        </div>
      </div>
    </div>
  );
}
