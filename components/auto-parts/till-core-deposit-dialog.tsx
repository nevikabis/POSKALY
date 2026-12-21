"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { TillExtensionContext } from "@/components/pos/till-extensions";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPost, depositMethodsOf, num } from "@/lib/auto-parts/auto-parts-api";
import { setTillVehicleState, type PendingDeposit } from "@/lib/auto-parts/till-vehicle-store";

/**
 * BT P Auto Parts (D-777): after a sale with a part that carries a core, the counter takes the deposit (a chunk of its own).
 * The deposit is not on the sale: it is charged on its own by the way the customer pays it (`/cores/charge`, once per
 * line: a second tap answers the same deposits) and held until the old part comes back. "Skip" takes none: the customer
 * handed the old part over at the counter.
 */
export function TillCoreDepositDialog(context: TillExtensionContext & { deposit: PendingDeposit }) {
  return <CoreDepositDialog deposit={context.deposit} fp={context.fp} methods={context.settings.enabledTenders} registerSessionId={context.registerSessionId} onClose={() => setTillVehicleState({ deposit: null })} onCharged={context.refreshRegister} />;
}

/** `methods`: the shop's tenders (the till's `enabledTenders`); absent (a sale's page), every deposit method. */
export function CoreDepositDialog({ deposit, fp, methods: enabled, registerSessionId, onClose, onCharged }: { deposit: PendingDeposit; fp: (amount: number) => string; methods?: readonly string[]; registerSessionId?: string | null; onClose: () => void; onCharged: () => void }) {
  const t = useTranslations("autoParts.till.deposit");
  const methods = depositMethodsOf(enabled);
  const [method, setMethod] = useState<string>(methods[0]);
  const [busy, setBusy] = useState(false);
  const total = deposit.lines.reduce((sum, line) => sum + line.amount, 0);
  const close = () => { if (!busy) onClose(); };

  const charge = async () => {
    setBusy(true);
    try {
      const answer = await apPost<{ total: string; charged: number }>("/cores/charge", { saleId: deposit.saleId, method, registerSessionId, lines: deposit.lines.every((line) => line.saleLineId) ? deposit.lines.map((line) => ({ saleLineId: line.saleLineId, qty: line.qty })) : undefined });
      toast.success(t("charged", { amount: fp(num(answer.total)) }));
      onCharged();
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-w-md" data-testid="auto-parts-core-deposit">
        <DialogHeader>
          <DialogTitle>{t("title", { number: deposit.number })}</DialogTitle>
        </DialogHeader>
        <p className="text-small text-ink-3">{t("explain")}</p>
        <ul className="space-y-1 text-small">
          {deposit.lines.map((line) => (
            <li key={line.saleLineId ?? line.productId} className="flex justify-between">
              <span>
                {line.name} × {line.qty}
              </span>
              <span>{fp(line.amount)}</span>
            </li>
          ))}
          <li className="flex justify-between border-t pt-1 font-semibold">
            <span>{t("total")}</span>
            <span>{fp(total)}</span>
          </li>
        </ul>
        <label className="block text-small">
          {t("method")}
          <NativeSelect value={method} onChange={(event) => setMethod(event.target.value)}>
            {methods.map((value) => (
              <option key={value} value={value}>
                {t(`methods.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t("skip")}
          </Button>
          <Button onClick={() => void charge()} disabled={busy}>
            {t("charge")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
