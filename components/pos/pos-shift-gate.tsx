"use client";

import { IconTile } from "@/components/common/icon-tile";
import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { UserRound } from "@/components/icons/i/user-round";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useHydrated } from "@/hooks/use-client-value";
import type { POSRegisterState } from "@/hooks/use-pos-register";
import { readShiftSkipped, shiftGateState, writeShiftSkipped } from "@/lib/pos/shift-gate";
import { useShiftOpenForm } from "@/components/pos/shift-open-fields";
import { ShiftGateClockReminder } from "@/components/pos/time-clock/clock-reminders";

interface POSShiftGateProps {
  register: POSRegisterState;
  registerId: string;
  registerName?: string;
  isOffline: boolean;
  canOpen: boolean;
  requireOpenRegister: boolean;
  /** Another till dialog (the drawer, the cashier switch) is up: the gate waits behind it. */
  suppressed: boolean;
  /** Lets a colleague who may open the drawer switch in with their PIN. */
  onSwitchCashier: () => void;
  /** Shift R2: the notes and coins to count the float in (none: one figure). */
  denominations: number[];
  currency: string;
  fp: (amount: number) => string;
  /** Shift R6: Settings → POS's default and largest float (0: none). */
  floatLimits?: { defaultFloat: number; maxFloat: number };
}

/**
 * The shift gate (shift audit R1): with no drawer open on this register, the
 * till asks for one before the first sale: count the float and start the
 * shift, or sell without one where Settings → POS allows it. Rules in
 * lib/pos/shift-gate.ts.
 */
export function POSShiftGate({ register, registerId, registerName, isOffline, canOpen, requireOpenRegister, suppressed, onSwitchCashier, denominations, currency, fp, floatLimits }: POSShiftGateProps) {
  const t = useTranslations("pos.shiftGate");
  const tr = useTranslations("pos.register");
  const tCommon = useTranslations("common");
  const hydrated = useHydrated();
  const [busy, setBusy] = React.useState(false);
  const [skipped, setSkipped] = React.useState(false);

  // The tab's choice for this register; a drawer opened here forgets it, so the next close asks again.
  const hasSession = Boolean(register.session);
  React.useEffect(() => {
    if (!hydrated) return;
    if (hasSession) writeShiftSkipped(registerId, false);
    setSkipped(hasSession ? false : readShiftSkipped(registerId));
  }, [hydrated, hasSession, registerId]);

  const gate = shiftGateState({
    hasSession,
    loading: register.isLoading,
    skipped,
    requireOpenRegister,
    canOpen,
    closePending: register.closePending,
    isOffline,
  });
  const form = useShiftOpenForm({
    idPrefix: "pos-shift",
    label: t("openingCash"),
    denominations,
    currency,
    carryOver: register.carryOver,
    floatLimits,
    fp,
    disabled: !gate.canStart,
    autoFocus: gate.canStart,
  });
  if (!hydrated || suppressed || !gate.show) return null;

  const start = async () => {
    setBusy(true);
    try {
      await form.submit(register.open);
      form.reset();
      toast.success(t("started"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr("failed"));
    } finally {
      setBusy(false);
    }
  };

  const skip = () => {
    writeShiftSkipped(registerId, true);
    setSkipped(true);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200">
      <div role="dialog" aria-modal="true" aria-labelledby="pos-shift-gate-title" className="max-h-[92dvh] w-full max-w-md space-y-5 overflow-y-auto rounded-2xl border bg-background p-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <IconTile icon={<Lock />} />
          <div className="min-w-0">
            <h2 id="pos-shift-gate-title" className="text-base font-semibold">
              {t("title")}
            </h2>
            <p className="text-sm text-muted-foreground">{registerName ? t("subtitleAt", { register: registerName }) : t("subtitle")}</p>
          </div>
        </div>

        {form.fields}

        {gate.blockedBy === "permission" ? (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <span>{t("cannotOpen")}</span>
            <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 rounded-lg" onClick={onSwitchCashier}>
              <UserRound className="me-1.5 h-3.5 w-3.5" />
              {t("switchCashier")}
            </Button>
          </div>
        ) : null}
        {gate.blockedBy === "closePending" ? <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">{tr("closeWaitingToSync")}</p> : null}
        {/* HRM W1-B: "You have not clocked in yet", while HR's time clock is on here. */}
        <ShiftGateClockReminder isOffline={isOffline} />
        {isOffline && gate.canStart ? <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">{tr("offlineQueued")}</p> : null}

        <div className={gate.canSkip ? "grid grid-cols-2 gap-2" : undefined}>
          <Button variant="strong" type="button" className="h-11 w-full rounded-xl" disabled={busy || !gate.canStart || !form.ready} onClick={() => void start()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {t("start")}
          </Button>
          {gate.canSkip ? (
            <Button type="button" variant="secondary" className="h-11 w-full rounded-xl" disabled={busy} onClick={skip}>
              {t("sellWithout")}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{gate.canSkip ? t("sellWithoutHint") : t("required")}</p>

        <div className="flex justify-center">
          <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />
            {tCommon("backToDashboard")}
          </Link>
        </div>
      </div>
    </div>
  );
}
