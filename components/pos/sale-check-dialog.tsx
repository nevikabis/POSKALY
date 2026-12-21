"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { CircleX } from "@/components/icons/i/circle-x";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Button } from "@/components/ui/button";

export type POSSaleCheckState = {
  phase: "checking" | "not_taken" | "unknown";
  /** A gift card paid part of the sale: the message names it. */
  giftCardTender: boolean;
};

interface POSSaleCheckDialogProps {
  state: POSSaleCheckState | null;
  onCheckAgain: () => void;
  onClose: () => void;
}

/**
 * Gift Cards R1 (G1): the sale's POST gave no answer and the sale could not
 * be queued, so the till asks the server whether it went through
 * (lib/pos/sale-outcome-check.ts). The cart and the request key stay as they
 * are in every outcome: only the server's answer finishes or drops the sale.
 */
export function POSSaleCheckDialog({ state, onCheckAgain, onClose }: POSSaleCheckDialogProps) {
  const t = useTranslations("pos.saleCheck");
  if (!state) return null;
  const checking = state.phase === "checking";
  const title = checking ? t("checkingTitle") : state.phase === "not_taken" ? t("notTakenTitle") : t("unknownTitle");
  const message = checking
    ? t("checking")
    : state.phase === "not_taken"
      ? state.giftCardTender
        ? t("notTakenGiftCard")
        : t("notTaken")
      : t("unknown");
  const note = checking ? t("checkingNote") : state.phase === "not_taken" ? t("notTakenNote") : t("unknownNote");
  const Icon = checking ? Loader2 : state.phase === "not_taken" ? CircleX : AlertTriangle;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="pos-sale-check-title"
        aria-describedby="pos-sale-check-message"
        aria-busy={checking}
        className="bg-background w-full max-w-md rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300"
      >
        <div className="flex items-start gap-3 px-5 py-5">
          <Icon className={checking ? "mt-0.5 h-5 w-5 shrink-0 animate-spin text-muted-foreground" : "mt-0.5 h-5 w-5 shrink-0 text-destructive"} aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <h2 id="pos-sale-check-title" className="text-base font-semibold">
              {title}
            </h2>
            <p id="pos-sale-check-message" role="status" className="text-sm font-medium">
              {message}
            </p>
            <p className="text-xs text-muted-foreground">{note}</p>
          </div>
        </div>
        {!checking ? (
          <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
            {state.phase === "unknown" ? (
              <>
                <Button variant="ghost" onClick={onClose} className="rounded-xl">
                  {t("close")}
                </Button>
                <Button variant="strong" onClick={onCheckAgain} className="rounded-xl" autoFocus>
                  <RefreshCw className="me-2 h-4 w-4" aria-hidden />
                  {t("checkAgain")}
                </Button>
              </>
            ) : (
              <Button variant="strong" onClick={onClose} className="rounded-xl" autoFocus>
                {t("ok")}
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
