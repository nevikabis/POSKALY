"use client";

import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Printer } from "@/components/icons/i/printer";
import { FileText } from "@/components/icons/i/file-text";
import { Plus } from "@/components/icons/i/plus";
import { Store } from "@/components/icons/i/store";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { POSReceiptSender } from "@/components/pos/pos-receipt-sender";

interface POSSaleCompleteModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  number: string;
  total: number;
  itemCount?: number;
  onViewReceipt: () => void;
  onPrintReceipt: () => void;
  /** BT T3 Fashion (posmic D-767): Settings → POS "Gift receipts": the price-free receipt. Absent: no button. */
  onPrintGiftReceipt?: () => void;
  onNewSale: () => void;
  fp: (amount: number) => string;
  paymentMethod?: string | null;
  /** The branch the sale was rung up at, taken from the receipt. */
  branchName?: string | null;
  /** The sale's server id; null for a sale queued offline. */
  saleId?: string | null;
  defaultEmail?: string;
  defaultPhone?: string;
  receiptChannels?: { email: boolean; sms: boolean };
  /** What is still owed, and why (a deposit's balance or a credit sale). */
  due?: number;
  dueLabel?: string | null;
  /** Lines a module adds below the total (L1: points earned, a gift card's balance). */
  extra?: React.ReactNode;
}

/** The sale-complete screen (main-app's sale-complete-modal). */
export function POSSaleCompleteModal({
  open,
  onOpenChange,
  number,
  total,
  itemCount,
  onViewReceipt,
  onPrintReceipt,
  onPrintGiftReceipt,
  onNewSale,
  fp,
  paymentMethod,
  branchName,
  saleId,
  defaultEmail,
  defaultPhone,
  receiptChannels,
  due,
  dueLabel,
  extra,
}: POSSaleCompleteModalProps) {
  const t = useTranslations("pos.complete");
  const synced = Boolean(saleId);
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className={cn("bg-background w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl", "animate-in zoom-in-95 slide-in-from-bottom-2 duration-300")}>
        <div className="flex flex-col items-center px-6 pt-8 pb-6 text-center sm:px-8">
          <div className="relative mb-5 flex items-center justify-center">
            <div className="absolute inset-0 -m-2 rounded-full bg-status-success/10 animate-ping" />
            <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-status-success-soft">
              <Check className="h-8 w-8 text-status-success-ink" strokeWidth={2.5} />
            </div>
          </div>
          <h2 className="text-xl font-semibold tracking-tight">{t("title")}</h2>
          <p className="mt-1.5 font-mono text-xs text-muted-foreground">{number}</p>
          <div className="mt-5 w-full">
            <p className="text-3xl font-bold tracking-tight tabular-nums sm:text-4xl">{fp(total)}</p>
            {itemCount !== undefined ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("items", { count: itemCount })}
                {paymentMethod ? ` · ${paymentMethod}` : ""}
              </p>
            ) : null}
            {due && due > 0 ? (
              <p className="mt-2 text-sm font-medium text-status-warning-ink">
                {dueLabel ?? t("due")}: {fp(due)}
              </p>
            ) : null}
            {branchName ? (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">
                <Store className="h-3 w-3" />
                {t("soldAt", { name: branchName })}
              </p>
            ) : null}
            {extra}
          </div>
          <div className="mt-5 w-full">
            <POSReceiptSender saleId={saleId ?? null} defaultEmail={defaultEmail} defaultPhone={defaultPhone} receiptChannels={receiptChannels} />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 border-t bg-muted/30 px-4 py-4 sm:gap-3">
          <Button type="button" variant="ghost" onClick={onViewReceipt} disabled={!synced} title={!synced ? t("offlineHint") : undefined} className="h-10 min-w-[8.5rem] flex-1 basis-auto rounded-xl text-sm font-medium text-foreground hover:bg-muted">
            <FileText className="mr-1.5 h-4 w-4" />
            {t("viewReceipt")}
          </Button>
          <Button type="button" variant="ghost" onClick={onPrintReceipt} className="h-10 min-w-[8.5rem] flex-1 basis-auto rounded-xl text-sm font-medium text-foreground hover:bg-muted">
            <Printer className="mr-1.5 h-4 w-4" />
            {t("printReceipt")}
          </Button>
          {onPrintGiftReceipt ? (
            <Button type="button" variant="ghost" onClick={onPrintGiftReceipt} className="h-10 min-w-[8.5rem] flex-1 basis-auto rounded-xl text-sm font-medium text-foreground hover:bg-muted" data-gift-receipt="">
              <Printer className="mr-1.5 h-4 w-4" />
              {t("giftReceipt")}
            </Button>
          ) : null}
          <Button type="button" onClick={onNewSale} className="h-10 min-w-[8.5rem] flex-1 basis-auto rounded-xl text-sm font-semibold">
            <Plus className="mr-1.5 h-4 w-4" />
            {t("newSale")}
          </Button>
        </div>
      </div>
    </div>
  );
}
