"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { Link2 } from "@/components/icons/i/link-2";
import { Phone } from "@/components/icons/i/phone";
import { Button } from "@/components/ui/button";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { ScheduleTable } from "@/components/patterns/schedule-table";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { describeApiError } from "@/lib/api/client";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";
import {
  allocatePayment, cancelContract, listPlans, logCall, newKey, payoffQuote, recordDownPayment, recordPayment, recordPayoff, reschedulePreview, rescheduleCommit, reversePayment, writeOffContract,
  type AllocateAnswer, type Frequency, type MoneyMethod, type PayoffQuote, type Plan, type ReschedulePreview,
} from "./installments-client";
import { formatDay, newDay, num, pngFile, todayText, useSay } from "./format";
import { plannedLines } from "./schedule-view";
import { METHOD_WORDS } from "./statuses";
import { Banner } from "./parts";

export interface ContractRef { id: string; number: string; customerName: string }
interface Base { contract: ContractRef; open: boolean; onClose: () => void; onDone: () => void }

const moneyText = (value: number) => String(Number(value.toFixed(4)));
const METHODS: MoneyMethod[] = ["cash", "card", "bank", "manual"];

function useDebounced<T>(value: T, ms = 250): T {
  const [state, setState] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setState(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return state;
}

function MethodFields({ method, setMethod, reference, setReference, paidOn, setPaidOn, withDate }: { method: MoneyMethod; setMethod: (m: MoneyMethod) => void; reference: string; setReference: (v: string) => void; paidOn?: string; setPaidOn?: (v: string) => void; withDate?: boolean }) {
  const say = useSay();
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="in-method">{say("pay.method", "Method")}</Label>
        <NativeSelect id="in-method" value={method} onChange={(event) => setMethod(event.target.value as MoneyMethod)}>
          {METHODS.map((m) => <option key={m} value={m}>{say(`method.${m}`, METHOD_WORDS[m] ?? m)}</option>)}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="in-ref">{say("pay.reference", "Reference (optional)")}</Label>
        <Input id="in-ref" value={reference} onChange={(event) => setReference(event.target.value)} />
      </div>
      {withDate && setPaidOn ? (
        <div className="space-y-1.5">
          <Label htmlFor="in-date">{say("pay.date", "Date")}</Label>
          <DateField id="in-date" value={paidOn ?? todayText()} onChange={setPaidOn} disableAfter={new Date()} />
        </div>
      ) : null}
    </>
  );
}

/** IN3 Record payment (modal 520): what is applied comes from the server's dry run; "Record down payment" while waiting for it. */
export function RecordPaymentDialog({ contract, open, onClose, onDone, downPayment }: Base & { downPayment?: { amount: string } }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const { currency } = useCurrency();
  const key = useRef(newKey());
  const [amount, setAmount] = useState<number | undefined>(downPayment ? num(downPayment.amount) : undefined);
  const [method, setMethod] = useState<MoneyMethod>("cash");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(todayText());
  const [dry, setDry] = useState<AllocateAnswer | null>(null);
  const [dryLoading, setDryLoading] = useState(false);
  const [choices, setChoices] = useState<AllocateAnswer["choices"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounced = useDebounced(amount);

  useEffect(() => {
    if (!open || downPayment) return;
    allocatePayment(contract.id, "0").then((answer) => setChoices(answer.choices)).catch(() => undefined);
  }, [open, contract.id, downPayment]);
  useEffect(() => {
    if (!open || downPayment || !debounced || debounced <= 0) {
      setDry(null);
      return;
    }
    let live = true;
    setDryLoading(true);
    allocatePayment(contract.id, moneyText(debounced))
      .then((answer) => live && setDry(answer))
      .catch((cause) => live && setError(describeApiError(cause, say("pay.previewFailed", "Could not work out how this is applied"))))
      .finally(() => live && setDryLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, open, contract.id, downPayment]);

  const over = dry?.over ?? false;
  const submit = async () => {
    if (!amount || amount <= 0) return;
    setBusy(true);
    setError(null);
    try {
      const body = { amount: moneyText(amount), method, reference: reference.trim() || null, paidOn, idempotencyKey: key.current };
      if (downPayment) await recordDownPayment(contract.id, body);
      else await recordPayment(contract.id, body);
      toast.success(downPayment ? say("pay.downDone", "Down payment recorded") : say("pay.done", "Payment recorded"));
      onDone();
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, say("pay.failed", "Could not record this payment")));
    } finally {
      setBusy(false);
    }
  };
  const chip = (label: string, value: string | undefined) =>
    value && num(value) > 0 ? (
      <button key={label} type="button" className="rounded-full border border-border px-3 py-1 text-small hover:bg-muted" onClick={() => setAmount(num(value))}>
        {label} {fp(num(value))}
      </button>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="installment-pay-dialog">
        <DialogHeader>
          <DialogTitle>{downPayment ? say("pay.downTitle", "Record down payment") : say("pay.title", "Record payment")}</DialogTitle>
          <DialogDescription>{contract.number} · {contract.customerName}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {error ? <Banner tone="danger">{error}</Banner> : null}
          <div className="space-y-1.5">
            <Label htmlFor="in-amount">{say("pay.amount", "Amount")}</Label>
            <CurrencyNumberInput id="in-amount" autoFocus currencySymbol={currency.symbol} value={amount} min={0} onValueChange={setAmount} aria-invalid={over} />
            {over ? <p className="text-small text-status-danger-ink">{say("pay.over", "More than the balance ({balance})", { balance: fp(num(dry?.balance)) })}</p> : null}
            {choices ? (
              <div className="flex flex-wrap gap-2 pt-1">
                {chip(say("pay.chipNext", "Next due"), choices.nextDue)}
                {chip(say("pay.chipLate", "All late"), choices.allLate)}
                {chip(say("pay.chipPayoff", "Pay off"), choices.payoff)}
              </div>
            ) : null}
          </div>
          <MethodFields method={method} setMethod={setMethod} reference={reference} setReference={setReference} paidOn={paidOn} setPaidOn={setPaidOn} withDate />
          {!downPayment ? (
            <div className="space-y-1" aria-live="polite">
              <p className="text-small font-medium">{say("pay.applied", "How it is applied")}</p>
              {dryLoading ? <div className="h-10 animate-pulse rounded-control bg-muted" /> : dry && dry.allocation.length > 0 ? (
                <ul className="space-y-0.5 text-caption text-ink-2">
                  {dry.allocation.flatMap((row) => [
                    ...(num(row.lateFee) > 0 ? [<li key={`${row.lineId}-l`}>{say("pay.lateFeeLine", "Late fee, payment {n}", { n: row.number })} · {fp(num(row.lateFee))}</li>] : []),
                    ...(num(row.principal) > 0 || num(row.fee) > 0
                      ? [<li key={`${row.lineId}-p`}>{say("pay.paymentLine", "Payment {n}", { n: row.number })} · {fp(num(row.principal))}{num(row.fee) > 0 ? ` + ${fp(num(row.fee))} ${say("schedule.fee", "Fee").toLowerCase()}` : ""}{row.closes ? "" : ` (${say("pay.part", "part")})`}</li>]
                      : []),
                  ])}
                </ul>
              ) : <p className="text-caption text-ink-3">{say("pay.appliedHelp", "Enter an amount to see how it is applied.")}</p>}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void submit()} disabled={busy || !amount || amount <= 0 || over} data-testid="installment-pay-submit">
            {say("pay.record", "Record {amount}", { amount: fp(amount ?? 0) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** IN6 Early payoff (modal 520): every figure from `installments.payoff.quote`. */
export function PayoffDialog({ contract, open, onClose, onDone }: Base) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const key = useRef(newKey());
  const [quote, setQuote] = useState<PayoffQuote | null>(null);
  const [method, setMethod] = useState<MoneyMethod>("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) payoffQuote(contract.id).then(setQuote).catch((cause) => setError(describeApiError(cause, say("payoff.quoteFailed", "Could not get the payoff amount"))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, contract.id]);
  const submit = async () => {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      await recordPayoff(contract.id, { amount: quote.total, method, reference: reference.trim() || null, idempotencyKey: key.current });
      toast.success(say("payoff.done", "{ref} is paid off", { ref: contract.number }));
      onDone();
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, say("pay.failed", "Could not record this payment")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{say("payoff.title", "Pay off {ref} early", { ref: contract.number })}</DialogTitle>
          <DialogDescription>{contract.customerName}</DialogDescription>
        </DialogHeader>
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {quote ? (
          <div className="space-y-4">
            <div>
              <p className="text-figure-l font-semibold tabular-nums">{fp(num(quote.total))}</p>
              <p className="text-body text-ink-2">{say("payoff.today", "to pay off today")}</p>
            </div>
            <dl className="divide-y divide-border rounded-control border border-border px-3 text-body">
              <div className="flex justify-between py-2"><dt>{say("payoff.unpaid", "Unpaid payments")}</dt><dd className="tabular-nums">{fp(num(quote.unpaid))}</dd></div>
              <div className="flex justify-between py-2"><dt>{say("payoff.lateFees", "Late fees")}</dt><dd className="tabular-nums">{fp(num(quote.lateFees))}</dd></div>
              {num(quote.unearnedFee) > 0 ? <div className="flex justify-between py-2"><dt>{say("payoff.unearned", "Fee not yet earned")}</dt><dd className="tabular-nums">−{fp(num(quote.unearnedFee))}</dd></div> : null}
              <div className="flex justify-between py-2 font-semibold"><dt>{say("payoff.total", "Total")}</dt><dd className="tabular-nums">{fp(num(quote.total))}</dd></div>
            </dl>
            <MethodFields method={method} setMethod={setMethod} reference={reference} setReference={setReference} />
            <p className="text-caption text-ink-3">{say("payoff.note", "The goods are released and reminders stop.")}</p>
          </div>
        ) : error ? null : <div className="h-40 animate-pulse rounded-control bg-muted" aria-busy="true" />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void submit()} disabled={!quote || busy}>{say("payoff.record", "Record payoff {amount}", { amount: fp(num(quote?.total)) })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** IN7 Write off (confirm 400, danger). */
export function WriteOffDialog({ contract, balance, open, onClose, onDone }: Base & { balance: string }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      type="danger"
      title={say("writeOff.title", "Write off {ref}?", { ref: contract.number })}
      description={say("writeOff.body", "{amount} owed by {name} moves to bad debts. Reminders stop and the contract closes. A later payment is recorded as recovered.", { amount: fp(num(balance)), name: contract.customerName })}
      confirmText={say("writeOff.confirm", "Write off")}
      cancelText={say("cancel", "Cancel")}
      loading={busy}
      onConfirm={() => {
        if (!reason.trim()) return;
        setBusy(true);
        writeOffContract(contract.id, reason.trim())
          .then((answer) => {
            // CG3 (W4-J2): above the approval amount the write-off waits for a second person.
            const waiting = (answer as unknown as { waitingForApproval?: boolean } | undefined)?.waitingForApproval === true;
            toast.success(waiting ? say("writeOff.waiting", "Sent for approval: {ref} is written off once someone else approves it", { ref: contract.number }) : say("writeOff.done", "{ref} written off", { ref: contract.number }));
            onDone();
            onClose();
          })
          .catch((cause) => toast.error(describeApiError(cause, say("writeOff.failed", "Could not write this off"))))
          .finally(() => setBusy(false));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="in-wo-reason">{say("reason", "Reason")}</Label>
        <Textarea id="in-wo-reason" value={reason} onChange={(event) => setReason(event.target.value)} required />
      </div>
    </ConfirmDialog>
  );
}

/**
 * P3A (D-669): reverse one recorded payment (a bounced cheque, a payment on the wrong contract), with a reason. The server undoes
 * its allocation (the lines reopen, the late fees it paid are owed again), mirrors its journal and keeps the row, marked.
 */
export function ReversePaymentDialog({ contract, payment, open, onClose, onDone }: Base & { payment: { id: string; number: string; amount: string; kind: string } }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      type="danger"
      title={say("reverse.title", "Reverse payment {number}?", { number: payment.number })}
      description={
        payment.kind === "recovery"
          ? say("reverse.bodyRecovery", "{amount} recovered on {ref} goes back to bad debts. The payment stays on the list, marked reversed.", { amount: fp(num(payment.amount)), ref: contract.number })
          : say("reverse.body", "{amount} comes off what {name} has paid on {ref}. The payments it paid open again, with any late fee it paid. The payment stays on the list, marked reversed.", { amount: fp(num(payment.amount)), name: contract.customerName, ref: contract.number })
      }
      confirmText={say("reverse.confirm", "Reverse payment")}
      cancelText={say("cancel", "Cancel")}
      loading={busy}
      onConfirm={() => {
        if (!reason.trim()) return;
        setBusy(true);
        reversePayment(contract.id, payment.id, reason.trim())
          .then(() => {
            toast.success(say("reverse.done", "Payment {number} reversed", { number: payment.number }));
            onDone();
            onClose();
          })
          .catch((cause) => toast.error(describeApiError(cause, say("reverse.failed", "Could not reverse this payment"))))
          .finally(() => setBusy(false));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="in-rev-reason">{say("reason", "Reason")}</Label>
        <Textarea id="in-rev-reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder={say("reverse.reasonHint", "The cheque bounced")} required />
      </div>
    </ConfirmDialog>
  );
}

/** Cancel a contract still waiting for its down payment. */
export function CancelContractDialog({ contract, open, onClose, onDone }: Base) {
  const say = useSay();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      type="warning"
      title={say("cancelContract.title", "Cancel {ref}?", { ref: contract.number })}
      description={say("cancelContract.body", "The goods held for this contract are released.")}
      confirmText={say("cancelContract.confirm", "Cancel contract")}
      cancelText={say("back", "Back")}
      loading={busy}
      onConfirm={() => {
        if (!reason.trim()) return;
        setBusy(true);
        cancelContract(contract.id, reason.trim())
          .then(() => { onDone(); onClose(); })
          .catch((cause) => toast.error(describeApiError(cause, say("cancelContract.failed", "Could not cancel this contract"))))
          .finally(() => setBusy(false));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="in-cancel-reason">{say("reason", "Reason")}</Label>
        <Textarea id="in-cancel-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
    </ConfirmDialog>
  );
}

/** IN5 Reschedule or refinance (modal 720): the new schedule is the server's preview. */
export function RescheduleDialog({ contract, open, onClose, onDone, balanceLine, lateCount, signOnReschedule, lateFees }: Base & { balanceLine: string; lateCount: number; signOnReschedule: boolean; lateFees: string }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const locale = useLocale();
  const [mode, setMode] = useState<"same" | "refinance">("same");
  const [count, setCount] = useState(6);
  const [frequency, setFrequency] = useState<Frequency>("monthly");
  const [firstDue, setFirstDue] = useState(newDay(30));
  const [planId, setPlanId] = useState("");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [waive, setWaive] = useState(false);
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [preview, setPreview] = useState<ReschedulePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) listPlans({ status: "active" }).then((page) => setPlans(page.items)).catch(() => setPlans([]));
  }, [open]);
  const body = { mode, firstDueOn: firstDue, waiveLateFees: waive, ...(mode === "same" ? { paymentCount: count, frequency } : { planId: planId || null }) };
  const debouncedKey = useDebounced(JSON.stringify(body));
  useEffect(() => {
    if (!open || (mode === "refinance" && !planId)) {
      setPreview(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    reschedulePreview(contract.id, JSON.parse(debouncedKey) as typeof body)
      .then((answer) => live && setPreview(answer))
      .catch((cause) => live && setError(describeApiError(cause, say("reschedule.previewFailed", "Could not work out the new schedule"))))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedKey, open, mode, planId, contract.id]);

  const submit = async () => {
    if (!reason.trim()) return setError(say("reschedule.reasonNeeded", "Say why the schedule changes"));
    if (signOnReschedule && !signature) return setError(say("reschedule.signNeeded", "Ask the customer to sign"));
    setBusy(true);
    setError(null);
    try {
      let signatureFileId: string | null = null;
      if (signature) signatureFileId = (await uploadFile(await pngFile(signature.png, "reschedule-signature.png")))._id;
      await rescheduleCommit(contract.id, { ...(JSON.parse(debouncedKey) as typeof body), reason: reason.trim(), signatureFileId });
      toast.success(say("reschedule.done", "{ref} rescheduled", { ref: contract.number }));
      onDone();
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, say("reschedule.failed", "Could not reschedule this contract")));
    } finally {
      setBusy(false);
    }
  };
  const lines = preview ? plannedLines(showAll ? preview.plan.lines : preview.plan.lines.slice(0, 6), fp, locale, say) : [];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-[720px] overflow-y-auto" data-testid="installment-reschedule-dialog">
        <DialogHeader>
          <DialogTitle>{say("reschedule.title", "Reschedule {ref}", { ref: contract.number })}</DialogTitle>
          <DialogDescription>{balanceLine}{lateCount > 0 ? ` · ${say("reschedule.lateCount", "{n} payment late", { n: lateCount })}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {error ? <Banner tone="danger">{error}</Banner> : null}
          <section className="space-y-1 border-b border-border pb-4">
            <h3 className="text-title-3">{say("reschedule.left", "What is left")}</h3>
            <div className="flex justify-between text-body"><span className="text-ink-2">{say("reschedule.lateFees", "Late fees")}</span><span className="tabular-nums">{fp(num(lateFees))}</span></div>
            <label className="flex items-center gap-2 pt-1 text-body"><Switch checked={waive} onCheckedChange={setWaive} />{say("reschedule.waive", "Waive late fees")}</label>
          </section>
          <section className="space-y-3 border-b border-border pb-4">
            <h3 className="text-title-3">{say("reschedule.new", "New schedule")}</h3>
            <OptionCardGroup value={mode} onValueChange={(value) => setMode(value as typeof mode)} className="sm:grid-cols-2">
              <OptionCard value="same" icon={<CalendarPlus />} title={say("reschedule.same", "Same plan, new dates")} />
              <OptionCard value="refinance" title={say("reschedule.refinance", "Change plan (refinance)")} />
            </OptionCardGroup>
            {mode === "refinance" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="in-rs-plan">{say("reschedule.plan", "Plan")}</Label>
                  <NativeSelect id="in-rs-plan" value={planId} onChange={(event) => setPlanId(event.target.value)}>
                    <option value="">{say("reschedule.choosePlan", "Choose a plan")}</option>
                    {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5"><Label htmlFor="in-rs-first2">{say("reschedule.firstDue", "First due")}</Label><DateField id="in-rs-first2" value={firstDue} onChange={setFirstDue} disableBefore={new Date()} /></div>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5"><Label>{say("reschedule.payments", "Payments")}</Label><QuantityStepper value={count} onChange={setCount} min={1} max={36} label={say("reschedule.payments", "Payments")} /></div>
                <div className="space-y-1.5"><Label htmlFor="in-rs-freq">{say("reschedule.frequency", "Frequency")}</Label>
                  <NativeSelect id="in-rs-freq" value={frequency} onChange={(event) => setFrequency(event.target.value as Frequency)}>
                    <option value="daily">{say("freq.daily", "daily")}</option><option value="weekly">{say("freq.weekly", "weekly")}</option><option value="monthly">{say("freq.monthly", "monthly")}</option>
                  </NativeSelect></div>
                <div className="space-y-1.5"><Label htmlFor="in-rs-first">{say("reschedule.firstDue", "First due")}</Label><DateField id="in-rs-first" value={firstDue} onChange={setFirstDue} disableBefore={new Date()} /></div>
              </div>
            )}
            {preview && num(preview.plan.refinanceFee) > 0 ? <p className="text-small text-ink-2">{say("reschedule.refinanceFee", "Refinance fee {amount}, shown to the customer", { amount: fp(num(preview.plan.refinanceFee)) })}</p> : null}
          </section>
          <section className="space-y-3 border-b border-border pb-4" aria-live="polite">
            <h3 className="text-title-3">{say("reschedule.preview", "Preview")}</h3>
            {loading && !preview ? <div className="h-32 animate-pulse rounded-control bg-muted" /> : preview ? (
              <>
                <p className="text-body">{say("reschedule.was", "Was {oldCount} × {oldAmount} {oldFreq} · now {newCount} × {newAmount} {newFreq}", { oldCount: preview.was.count, oldAmount: fp(num(preview.was.amount)), oldFreq: preview.was.frequency, newCount: preview.now.count, newAmount: fp(num(preview.now.amount)), newFreq: preview.now.frequency })}</p>
                <ScheduleTable kind="installment" lines={lines} state={loading ? "loading" : "ready"} />
                {preview.plan.lines.length > 6 && !showAll ? <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>{say("reschedule.showAll", "Show all")}</Button> : null}
              </>
            ) : <p className="text-small text-ink-3">{say("reschedule.previewHelp", "Choose the new terms to see the schedule.")}</p>}
          </section>
          <div className="space-y-1.5">
            <Label htmlFor="in-rs-reason">{say("reason", "Reason")}</Label>
            <Textarea id="in-rs-reason" value={reason} onChange={(event) => setReason(event.target.value)} required />
          </div>
          {signOnReschedule ? <SignaturePad label={say("reschedule.signature", "Customer signature")} consent={say("reschedule.consent", "I agree to the new payment plan.")} value={signature} onChange={setSignature} /> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void submit()} disabled={busy || !preview || loading}>{mode === "refinance" ? say("reschedule.confirmRefinance", "Refinance") : say("reschedule.confirm", "Reschedule")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const OUTCOMES = ["reached", "no_answer", "wrong_number", "promised", "refused"] as const;
const OUTCOME_WORDS: Record<(typeof OUTCOMES)[number], string> = { reached: "Reached", no_answer: "No answer", wrong_number: "Wrong number", promised: "Promised to pay", refused: "Refused" };

/** IN11 Log a call (modal 520): writes a history entry on the contract and the card's tag. */
export function LogCallDialog({ contract, open, onClose, onDone }: Base) {
  const say = useSay();
  const { currency } = useCurrency();
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>("reached");
  const [on, setOn] = useState(newDay(3));
  const [amount, setAmount] = useState<number | undefined>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await logCall(contract.id, { outcome, note: note.trim() || null, ...(outcome === "promised" ? { promisedOn: on, promisedAmount: amount ? moneyText(amount) : null } : {}) });
      onDone();
      onClose();
    } catch (cause) {
      toast.error(describeApiError(cause, say("call.failed", "Could not save this call")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{say("call.title", "Log a call")}</DialogTitle>
          <DialogDescription>{contract.number} · {contract.customerName}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div role="radiogroup" aria-label={say("call.outcomeLabel", "Outcome")} className="flex flex-wrap gap-2">
            {OUTCOMES.map((value) => (
              <button key={value} type="button" role="radio" aria-checked={outcome === value} onClick={() => setOutcome(value)} className={`rounded-full border px-3 py-1 text-small ${outcome === value ? "border-action bg-action-soft font-medium" : "border-border"}`}>
                {say(`call.outcome.${value}`, OUTCOME_WORDS[value])}
              </button>
            ))}
          </div>
          {outcome === "promised" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="in-call-date">{say("call.date", "Date")}</Label><DateField id="in-call-date" value={on} onChange={setOn} disableBefore={new Date()} /></div>
              <div className="space-y-1.5"><Label htmlFor="in-call-amount">{say("call.amount", "Amount")}</Label><CurrencyNumberInput id="in-call-amount" currencySymbol={currency.symbol} value={amount} min={0} onValueChange={setAmount} /></div>
            </div>
          ) : null}
          <div className="space-y-1.5"><Label htmlFor="in-call-note">{say("call.note", "Note")}</Label><Textarea id="in-call-note" value={note} onChange={(event) => setNote(event.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void save()} disabled={busy}><Phone className="me-1.5 size-4" aria-hidden />{say("save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
