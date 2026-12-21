"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { useMoney } from "@/components/accounting/accounting-ui";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PayChangeStatus, PayType } from "@/lib/hr/hr-values";
import type { PayChangeView } from "@/lib/hr/pay-changes";
import { changePercent, PAY_CHANGE_LIMITS, raisedAmount } from "@/lib/hr/pay-changes-rules";
import { DONE_BADGE, MUTED_BADGE, OPEN_BADGE, WARN_BADGE, usePayLabels } from "./pay-ui";

/**
 * The words and the dialogs of pay changes (docs/HRM2_PLAN.md §4.11), shared
 * by HR → Payroll → Pay changes, the card on an employee's Pay tab and
 * probation's "Confirm".
 */

// i18n-prefix: hr.payChanges.status.
const STATUS_FALLBACK: Record<PayChangeStatus, string> = {
  draft: "Draft",
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Refused",
  applied: "Applied",
  cancelled: "Withdrawn",
};

const STATUS_BADGE: Record<PayChangeStatus, string> = {
  draft: MUTED_BADGE,
  pending: WARN_BADGE,
  approved: OPEN_BADGE,
  rejected: MUTED_BADGE,
  applied: DONE_BADGE,
  cancelled: MUTED_BADGE,
};

export function usePayChangeLabels() {
  const { tSafe, payType, payPer } = usePayLabels();
  const money = useMoney();
  return useMemo(
    () => ({
      tSafe,
      money,
      payType,
      payPer,
      status: (status: PayChangeStatus) => tSafe(`hr.payChanges.status.${status}`, STATUS_FALLBACK[status]),
      /** "+10%" or "−5%"; empty from nothing. */
      percent: (value: number | null) => (value === null ? "" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value)}%`),
      rate: (amount: number, type: PayType) => `${money(amount)} ${payPer(type)}`,
    }),
    [money, payPer, payType, tSafe],
  );
}

export function PayChangeStatusBadge({ status }: { status: PayChangeStatus }): ReactNode {
  const { status: label } = usePayChangeLabels();
  return (
    <Badge variant="outline" className={STATUS_BADGE[status]}>
      {label(status)}
    </Badge>
  );
}

/** The new rate as typed: an amount, or a percent of the rate on its day. */
export function NewRateFields({
  current,
  currency,
  mode,
  onModeChange,
  amount,
  onAmountChange,
  percent,
  onPercentChange,
  idPrefix,
  disabled,
}: {
  current: { amount: number; payType: PayType } | null;
  currency: string;
  mode: "amount" | "percent";
  onModeChange: (mode: "amount" | "percent") => void;
  amount: number | undefined;
  onAmountChange: (value: number | undefined) => void;
  percent: number | undefined;
  onPercentChange: (value: number | undefined) => void;
  idPrefix: string;
  disabled?: boolean;
}): ReactNode {
  const labels = usePayChangeLabels();
  const { tSafe } = labels;
  const target = mode === "amount" ? amount : current && percent !== undefined ? raisedAmount(current.amount, "percent", percent, currency) : undefined;
  const change = current && target !== undefined ? changePercent(current.amount, target) : null;
  return (
    <div className="space-y-3">
      <div className="flex gap-2" role="radiogroup" aria-label={tSafe("hr.payChanges.newRateBy", "The new rate as")}>
        <Button type="button" size="sm" variant={mode === "amount" ? "default" : "outline"} onClick={() => onModeChange("amount")} disabled={disabled} aria-pressed={mode === "amount"}>
          {tSafe("hr.payChanges.byAmount", "A new rate")}
        </Button>
        <Button type="button" size="sm" variant={mode === "percent" ? "default" : "outline"} onClick={() => onModeChange("percent")} disabled={disabled} aria-pressed={mode === "percent"}>
          {tSafe("hr.payChanges.byPercent", "A percent")}
        </Button>
      </div>
      {mode === "amount" ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-amount`} required>{tSafe("hr.payChanges.newRate", "New rate")}</Label>
          <NumberInput id={`${idPrefix}-amount`} inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty="keep" disabled={disabled} onValueChange={onAmountChange} />
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-percent`} required>{tSafe("hr.payChanges.percent", "Change in percent")}</Label>
          <NumberInput id={`${idPrefix}-percent`} inputMode="decimal" value={percent} min={-100} max={PAY_CHANGE_LIMITS.percent} step={0.01} whenEmpty="keep" disabled={disabled} onValueChange={onPercentChange} />
          <p className="text-muted-foreground text-xs">{tSafe("hr.payChanges.percentHint", "A cut is below zero.")}</p>
        </div>
      )}
      {current ? (
        <p className="text-muted-foreground text-xs" data-testid={`${idPrefix}-summary`}>
          {target !== undefined
            ? tSafe("hr.payChanges.fromTo", "From {from} to {to} {change}", { from: labels.rate(current.amount, current.payType), to: labels.rate(target, current.payType), change: labels.percent(change) })
            : tSafe("hr.payChanges.rateNow", "The rate now: {rate}", { rate: labels.rate(current.amount, current.payType) })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Propose a pay change" for one person: a new rate or a percent, from a
 * day, and why. A day a pay run already paid is allowed: the run stays as it
 * is and the difference is paid back on the next one.
 */
export function ProposePayChangeDialog({
  employeeId,
  employeeName,
  current,
  currency,
  today,
  lockedThrough,
  open,
  onOpenChange,
  onDone,
}: {
  employeeId: string;
  employeeName: string;
  current: { amount: number; payType: PayType } | null;
  currency: string;
  today: string;
  lockedThrough: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (change: PayChangeView) => void;
}): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const requestKey = useRequestKey("pay-change");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [mode, setMode] = useState<"amount" | "percent">("amount");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [percent, setPercent] = useState<number | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setEffectiveFrom(today);
    setMode("amount");
    setAmount(current?.amount);
    setPercent(undefined);
    setReason("");
    requestKey.reset();
  }, [open, today, current?.amount, requestKey]);

  const ready = Boolean(effectiveFrom) && (mode === "amount" ? amount !== undefined && amount >= 0 && amount !== current?.amount : percent !== undefined && percent !== 0);
  const reachesBack = Boolean(lockedThrough && effectiveFrom && effectiveFrom <= lockedThrough);

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const { change } = await apiClient.post<{ change: PayChangeView }>(
        "/api/hr/pay-changes",
        { employeeId, effectiveFrom, toAmount: mode === "amount" ? amount : null, percent: mode === "percent" ? percent : null, reason: reason.trim() || null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.payChanges.proposed", "The pay change waits for approval"));
      onDone(change);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md" data-testid="pay-change-propose-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.payChanges.proposeTitle", "Propose a pay change for {name}", { name: employeeName })}</DialogTitle>
          <DialogDescription>{tSafe("hr.payChanges.proposeDescription", "Someone who approves pay changes approves it; then the new rate holds from the day you choose.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="pay-change-from" required>{tSafe("hr.pay.from", "From")}</Label>
            <DateField id="pay-change-from" value={effectiveFrom} onChange={setEffectiveFrom} disabled={busy} endMonth={dayToDate(`${Number(today.slice(0, 4)) + 5}${today.slice(4)}`)} yearPicker />
            {reachesBack ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {tSafe("hr.payChanges.reachesBack", "A pay run already paid through {day}. It stays as it is; the difference is paid back on the next pay run.", { day: lockedThrough ?? "" })}
              </p>
            ) : null}
          </div>
          <NewRateFields
            current={current}
            currency={currency}
            mode={mode}
            onModeChange={setMode}
            amount={amount}
            onAmountChange={setAmount}
            percent={percent}
            onPercentChange={setPercent}
            idPrefix="pay-change"
            disabled={busy}
          />
          <div className="space-y-1.5">
            <Label htmlFor="pay-change-reason">{tSafe("hr.advances.reason", "Why")}</Label>
            <Textarea id="pay-change-reason" rows={2} maxLength={PAY_CHANGE_LIMITS.reason} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void send()} disabled={busy || !ready} data-testid="pay-change-propose-send">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.payChanges.propose", "Propose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Approve or refuse one change, with a note; approving says what it does to pay runs already approved. */
export function DecidePayChangeDialog({
  target,
  onOpenChange,
  onDone,
}: {
  target: { change: PayChangeView; decision: "approve" | "reject" } | null;
  onOpenChange: (open: boolean) => void;
  onDone: (change: PayChangeView) => void;
}): ReactNode {
  const labels = usePayChangeLabels();
  const { tSafe } = labels;
  const requestKey = useRequestKey("pay-change-decide");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    setNote("");
    requestKey.reset();
  }, [target, requestKey]);

  const send = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const { change } = await apiClient.post<{ change: PayChangeView }>(
        `/api/hr/pay-changes/${target.change.id}/decide`,
        { decision: target.decision, note: note.trim() || null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(target.decision === "approve" ? tSafe("hr.payChanges.approvedToast", "Approved: the new rate is set") : tSafe("hr.approvals.refusedToast", "Refused"));
      onDone(change);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const approve = target?.decision === "approve";
  const change = target?.change;
  return (
    <Dialog open={target !== null} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md" data-testid="pay-change-decide-dialog">
        <DialogHeader>
          <DialogTitle>{approve ? tSafe("hr.payChanges.approveTitle", "Approve the pay change") : tSafe("hr.payChanges.refuseTitle", "Refuse the pay change")}</DialogTitle>
          <DialogDescription>
            {change
              ? tSafe("hr.payChanges.decideDescription", "{name}: from {from} to {to}, from {day}.", {
                  name: change.employee.name,
                  from: labels.rate(change.fromAmount, change.payType),
                  to: labels.rate(change.toAmount, change.payType),
                  day: change.effectiveFrom,
                })
              : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {approve ? (
            <p className="text-muted-foreground text-xs">
              {tSafe("hr.payChanges.approveHint", "Pay runs already approved stay as they are: what they paid at the old rate since that day is paid back on the next pay run.")}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="pay-change-note">{tSafe("hr.payRuns.note", "Note (optional)")}</Label>
            <Textarea id="pay-change-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant={approve ? "default" : "destructive"} onClick={() => void send()} disabled={busy} data-testid="pay-change-decide-send">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : approve ? <CheckCircle2 className="mr-1.5 h-4 w-4" /> : <XCircle className="mr-1.5 h-4 w-4" />}
            {approve ? tSafe("hr.approvals.approve", "Approve") : tSafe("hr.approvals.refuse", "Refuse")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
