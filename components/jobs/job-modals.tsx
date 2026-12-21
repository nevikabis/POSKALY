"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { CircleX } from "@/components/icons/i/circle-x";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";
import { answerQuote, cancelJob, handOver, planVisit, sendQuote, takeDeposit, technicianBusy, type JobCard } from "./jobs-client";
import { StaffSelect } from "./job-pickers";
import { formatTime, fromLocalInput, num, toLocalInput } from "./jobs-format";

/**
 * CG3 W3-T5: the five 520px modals over the job record (and the board): SV17 Send quote, SV18 Record the customer's answer,
 * SV19 Hand over, SV20 Plan a visit, plus Cancel job and Take deposit. Each takes the job as the record has it, calls its route
 * and hands the answered job back (`onDone`). A refusal shows as a banner inside the modal and nothing moves.
 */
interface ModalProps {
  job: JobCard;
  open: boolean;
  onClose: () => void;
  onDone: (job: JobCard) => void;
}

const key = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-field border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}

// ── SV17 Send quote ────────────────────────────────────────────────────────────

export function SendQuoteDialog({ job, open, onClose, onDone }: ModalProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const { currency } = useCurrency();
  const [validUntil, setValidUntil] = useState("");
  const [deposit, setDeposit] = useState<number | undefined>(undefined);
  const [note, setNote] = useState("");
  const [channels, setChannels] = useState<Array<"sms" | "email">>(["sms"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noLines = job.lines.length === 0;
  const hasPhone = !!job.customer.phone;
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const toggle = (channel: "sms" | "email") => setChannels((current) => (current.includes(channel) ? current.filter((c) => c !== channel) : [...current, channel]));
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const sent = await sendQuote(job.id, { ...(validUntil ? { validUntil: new Date(`${validUntil}T23:59:00`).toISOString() } : {}), depositRequired: deposit ?? null, note: note.trim() || null, channels });
      toast.success(sent.delivered.length ? tSafe("cg3Jobs.quote.sentBy", "Quote sent by {channel}", { channel: sent.delivered.join(", ").toUpperCase() }) : tSafe("cg3Jobs.quote.sentLink", "Quote ready. Copy the link to send it."));
      onDone(sent.job);
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  const shown = job.lines.slice(0, 5);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="job-quote-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.quote.title", "Send quote")}</DialogTitle>
          <DialogDescription>{tSafe("cg3Jobs.quote.help", "Built from the parts and labour on the Work tab.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <ul className="divide-y divide-border rounded-field border border-border text-small">
            {shown.map((line) => (
              <li key={line.id} className="flex justify-between gap-3 px-3 py-2">
                <span className="truncate">{line.label}</span>
                <span className="tabular-nums">{fp(num(line.total))}</span>
              </li>
            ))}
            {job.lines.length > shown.length ? <li className="px-3 py-2 text-ink-2">{tSafe("cg3Jobs.quote.more", "+{n} more", { n: job.lines.length - shown.length })}</li> : null}
          </ul>
          <p className="text-display font-semibold tabular-nums" data-testid="job-quote-total">
            {fp(num(job.totals.total))}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="quote-valid">{tSafe("cg3Jobs.quote.validUntil", "Valid until")}</Label>
              <Input id="quote-valid" type="date" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="quote-deposit">{tSafe("cg3Jobs.quote.deposit", "Deposit to start")}</Label>
              <CurrencyNumberInput id="quote-deposit" currencySymbol={currency.symbol} value={deposit} min={0} onValueChange={setDeposit} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="quote-note">{tSafe("cg3Jobs.quote.note", "Note to the customer")}</Label>
            <Textarea id="quote-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{tSafe("cg3Jobs.quote.sendBy", "Send by")}</legend>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-body">
                <Checkbox checked={channels.includes("sms")} disabled={!hasPhone} onCheckedChange={() => toggle("sms")} />
                <span>
                  SMS
                  <span className="block text-small text-ink-2">{hasPhone ? job.customer.phone : tSafe("cg3Jobs.quote.noPhone", "No phone number")}</span>
                </span>
              </label>
              <label className="flex items-center gap-2 text-body">
                <Checkbox checked={channels.includes("email")} onCheckedChange={() => toggle("email")} />
                <span>Email</span>
              </label>
            </div>
          </fieldset>
          {noLines ? <p className="text-small text-status-warning-ink">{tSafe("cg3Jobs.quote.addFirst", "Add parts or labour first")}</p> : null}
          <ErrorBanner message={error} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || noLines} data-testid="job-quote-send">
            {tSafe("cg3Jobs.quote.title", "Send quote")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── SV18 Record the customer's answer ──────────────────────────────────────────

export function AnswerDialog({ job, open, onClose, onDone }: ModalProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const [answer, setAnswer] = useState<"approved" | "declined">("approved");
  const [via, setVia] = useState<"in_person" | "phone">("in_person");
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<"too_expensive" | "will_not_repair" | "other">("too_expensive");
  const [fee, setFee] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const quote = job.quotes.find((q) => q.status === "sent" || q.status === "viewed");
  const total = quote ? fp(num(quote.total)) : fp(num(job.totals.total));
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await answerQuote(job.id, {
        answer,
        via: answer === "approved" ? via : "phone",
        signaturePng: answer === "approved" && via === "in_person" ? (signature?.png ?? null) : null,
        signerName: signature?.signerName ?? null,
        note: answer === "approved" && via === "phone" ? note : null,
        reason: answer === "declined" ? reason : null,
        chargeCheckFee: answer === "declined" ? fee : false,
      });
      onDone(saved);
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="job-answer-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.answer.title", "Record answer")}</DialogTitle>
          <DialogDescription>{quote ? `${job.number} · ${total}` : job.number}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <OptionCardGroup value={answer} onValueChange={(value) => setAnswer(value as "approved" | "declined")} className="grid-cols-2 gap-2">
            <OptionCard value="approved" icon={<CircleCheck />} title={tSafe("cg3Jobs.answer.approved", "Approved")} />
            <OptionCard value="declined" icon={<CircleX />} title={tSafe("cg3Jobs.answer.declined", "Declined")} />
          </OptionCardGroup>
          {answer === "approved" ? (
            <>
              <NativeSelect value={via} onChange={(event) => setVia(event.target.value as "in_person" | "phone")} aria-label={tSafe("cg3Jobs.answer.how", "How the customer answered")}>
                <option value="in_person">{tSafe("cg3Jobs.answer.inPerson", "In person")}</option>
                <option value="phone">{tSafe("cg3Jobs.answer.byPhone", "By phone")}</option>
              </NativeSelect>
              {via === "in_person" ? (
                <SignaturePad label={tSafe("cg3Jobs.answer.signature", "Customer signature")} consent={tSafe("cg3Jobs.answer.consent", "I approve the quote of {amount} for this work.", { amount: total })} value={signature} onChange={setSignature} />
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="answer-note">{tSafe("cg3Jobs.answer.who", "Who you spoke to and when")}</Label>
                  <Textarea id="answer-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="answer-reason">{tSafe("cg3Jobs.answer.reason", "Reason")}</Label>
                <NativeSelect id="answer-reason" value={reason} onChange={(event) => setReason(event.target.value as typeof reason)}>
                  <option value="too_expensive">{tSafe("cg3Jobs.answer.tooExpensive", "Too expensive")}</option>
                  <option value="will_not_repair">{tSafe("cg3Jobs.answer.willNotRepair", "Will not repair")}</option>
                  <option value="other">{tSafe("cg3Jobs.answer.other", "Other")}</option>
                </NativeSelect>
              </div>
              <label className="flex items-center gap-2 text-body">
                <Checkbox checked={fee} onCheckedChange={(checked) => setFee(checked === true)} />
                {tSafe("cg3Jobs.answer.chargeFee", "Charge a check fee")}
              </label>
              <p className="text-small text-ink-2">{tSafe("cg3Jobs.answer.declinedHelp", "The job goes to Ready, marked Not repaired.")}</p>
            </>
          )}
          <ErrorBanner message={error} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={submit} disabled={busy} data-testid="job-answer-save">
            {tSafe("cg3Jobs.answer.save", "Save answer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── SV19 Hand over ─────────────────────────────────────────────────────────────

export function HandOverDialog({ job, open, onClose, onDone, askSignature, defaultWarrantyDays }: ModalProps & { askSignature: boolean; defaultWarrantyDays: number }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const [warranty, setWarranty] = useState(String(defaultWarrantyDays));
  const [covered, setCovered] = useState(false);
  const [method, setMethod] = useState<NonNullable<JobCard["handoverTenders"]>[number] | "">(job.handoverTenders?.[0] ?? "");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [reference, setReference] = useState("");
  const { currency } = useCurrency();
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestKey] = useState(key);
  const total = num(job.totals.total);
  const toPay = covered ? 0 : Math.max(0, total - num(job.deposit.amount));
  const needsPayment = !job.handoverSale && toPay > 0;
  const short = job.lines.find((line) => line.kind === "part" && line.stock === "short");
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await handOver(job.id, { coveredByWarranty: covered, ...(needsPayment && method ? { payment: { kind: method, amount: amount ?? toPay, ...(reference.trim() ? { reference: reference.trim() } : {}) } } : {}), warrantyDays: Number(warranty), signaturePng: signature?.png ?? null, signerName: signature?.signerName ?? null, note: note.trim() || null }, requestKey);
      if (result.collected) toast.success(tSafe("cg3Jobs.handover.done", "{ref} handed over", { ref: result.job.number }));
      else toast.success(tSafe("cg3Jobs.handover.saleMade", "Sale {number} made: {due} still to pay", { number: result.sale?.number ?? "", due: fp(num(result.sale?.due)) }));
      onDone(result.job);
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="job-handover-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.handover.title", "Hand over {ref}", { ref: job.number })}</DialogTitle>
          <DialogDescription>{tSafe("cg3Jobs.handover.help", "One sale is made from the lines. The parts leave stock now.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <p className="text-small text-ink-2">{tSafe("cg3Jobs.handover.toPay", "To pay")}</p>
            <p className="text-display font-semibold tabular-nums" data-testid="job-handover-topay">
              {fp(toPay)}
            </p>
            {num(job.deposit.amount) > 0 ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.handover.lessDeposit", "{total} less the {deposit} deposit", { total: fp(total), deposit: fp(num(job.deposit.amount)) })}</p> : null}
          </div>
          {short ? (
            <div role="alert" className="flex items-start gap-2 rounded-field border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {tSafe("cg3Jobs.handover.notEnough", "Not enough {part} at this branch", { part: short.label })}
            </div>
          ) : null}
          <div className="space-y-1.5">
            {!job.handoverSale && job.warrantyCovered ? (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={covered} onCheckedChange={(value) => setCovered(value === true)} />
                {tSafe("electronics.handover.covered", "Covered by warranty")}
              </label>
            ) : null}
            {needsPayment ? (
              <div className="space-y-2">
                <Label htmlFor="handover-payment">{tSafe("electronics.handover.method", "Payment method")}</Label>
                <NativeSelect id="handover-payment" value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
                  {(job.handoverTenders ?? []).map((kind) => <option key={kind} value={kind}>{tSafe(`pos.tenders.${kind}`, kind)}</option>)}
                  <option value="">{tSafe("electronics.handover.onAccount", "Leave on account")}</option>
                </NativeSelect>
                {method ? (
                  <>
                    <Label htmlFor="handover-amount">{tSafe("electronics.handover.amount", "Amount received")}</Label>
                    <CurrencyNumberInput id="handover-amount" currencySymbol={currency.symbol} min={0} value={amount ?? toPay} onValueChange={(value) => setAmount(value ?? undefined)} />
                    {method !== "cash" ? <>
                      <Label htmlFor="handover-reference">{tSafe("electronics.handover.reference", "Payment reference")}</Label>
                      <Input id="handover-reference" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={120} />
                    </> : null}
                  </>
                ) : null}
              </div>
            ) : null}
            <Label htmlFor="handover-warranty">{tSafe("cg3Jobs.handover.warranty", "Warranty")}</Label>
            <NativeSelect id="handover-warranty" value={warranty} onChange={(event) => setWarranty(event.target.value)}>
              <option value="0">{tSafe("cg3Jobs.handover.none", "None")}</option>
              {[30, 90, 180].map((days) => (
                <option key={days} value={days}>
                  {tSafe("cg3Jobs.handover.days", "{n} days on this work", { n: days })}
                </option>
              ))}
              {![0, 30, 90, 180].includes(Number(warranty)) ? <option value={warranty}>{tSafe("cg3Jobs.handover.days", "{n} days on this work", { n: warranty })}</option> : null}
            </NativeSelect>
          </div>
          <SignaturePad
            label={askSignature ? tSafe("cg3Jobs.handover.signature", "Customer signature") : `${tSafe("cg3Jobs.handover.signature", "Customer signature")} (${tSafe("cg3Jobs.optional", "Optional")})`}
            consent={tSafe("cg3Jobs.handover.consent", "I received my item.")}
            value={signature}
            onChange={setSignature}
            {...(askSignature && !signature && error ? { error: tSafe("cg3Jobs.handover.signRequired", "Ask the customer to sign") } : {})}
          />
          <div className="space-y-1.5">
            <Label htmlFor="handover-note">{tSafe("cg3Jobs.handover.note", "Note")}</Label>
            <Textarea id="handover-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} />
          </div>
          <ErrorBanner message={error} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || (needsPayment && !!method && (amount ?? toPay) <= 0)} data-testid="job-handover-save">
            {toPay > 0 ? (method ? tSafe("electronics.handover.takePayment", "Record payment and hand over") : tSafe("cg3Jobs.handover.takePayment", "Make sale for {amount}", { amount: fp(toPay) })) : tSafe("cg3Jobs.handover.title2", "Hand over")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── SV20 Plan a visit ──────────────────────────────────────────────────────────

export function PlanVisitDialog({ job, open, onClose, onDone }: ModalProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [from, setFrom] = useState(() => toLocalInput(new Date(Date.now() + 3_600_000).toISOString()));
  const [to, setTo] = useState(() => toLocalInput(new Date(Date.now() + 2 * 3_600_000).toISOString()));
  const [technician, setTechnician] = useState(job.technician?.id ?? "");
  const [address, setAddress] = useState(job.address ?? "");
  const [note, setNote] = useState("");
  const [tell, setTell] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyWindows, setBusyWindows] = useState<Array<{ startsAt: string; endsAt: string }>>([]);
  useEffect(() => {
    if (!open || !technician || !from || !to) return;
    let live = true;
    technicianBusy(technician, fromLocalInput(from), fromLocalInput(to))
      .then((result) => live && setBusyWindows(result.items))
      .catch(() => live && setBusyWindows([]));
    return () => {
      live = false;
    };
  }, [open, technician, from, to]);
  const warning = useMemo(() => (busyWindows.length > 0 ? tSafe("cg3Jobs.visit.busyWarning", "{name} has another visit at {time}", { name: "Technician", time: formatTime(busyWindows[0]!.startsAt, locale) }) : null), [busyWindows, locale, tSafe]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await planVisit(job.id, { startsAt: fromLocalInput(from), endsAt: fromLocalInput(to), technicianId: technician || null, address: address.trim() || null, note: note.trim() || null, tellCustomer: tell });
      onDone(result.job);
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="job-visit-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.visit.title", "Plan visit")}</DialogTitle>
          <DialogDescription>{job.number}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="visit-from">{tSafe("cg3Jobs.visit.from", "From")}</Label>
              <Input id="visit-from" type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="visit-to">{tSafe("cg3Jobs.visit.to", "To")}</Label>
              <Input id="visit-to" type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="visit-tech">{tSafe("cg3Jobs.visit.technician", "Technician")}</Label>
            <StaffSelect id="visit-tech" value={technician} onChange={setTechnician} optionalLabel={tSafe("cg3Jobs.unassigned", "Unassigned")} />
            {warning ? <p className="text-small text-status-warning-ink">{warning}</p> : technician ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.visit.free", "Free")}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="visit-address">{tSafe("cg3Jobs.form.address", "Address")}</Label>
            <Textarea id="visit-address" rows={2} value={address} onChange={(event) => setAddress(event.target.value)} maxLength={1000} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="visit-note">{tSafe("cg3Jobs.visit.note", "Note for the technician")}</Label>
            <Textarea id="visit-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} />
          </div>
          <label className="flex items-center gap-2 text-body">
            <Checkbox checked={tell} onCheckedChange={(checked) => setTell(checked === true)} />
            {tSafe("cg3Jobs.visit.tell", "Tell the customer")}
          </label>
          <ErrorBanner message={error} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || !from || !to} data-testid="job-visit-save">
            {tSafe("cg3Jobs.visit.title", "Plan visit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Cancel job ─────────────────────────────────────────────────────────────────

export function CancelJobDialog({ job, open, onClose, onDone }: ModalProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await cancelJob(job.id, reason.trim()));
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.cancelJob.title", "Cancel {ref}?", { ref: job.number })}</DialogTitle>
          <DialogDescription>{tSafe("cg3Jobs.cancelJob.help", "The parts it holds go back on the shelf.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason">{tSafe("cg3Jobs.cancelJob.reason", "Reason")}</Label>
          <Textarea id="cancel-reason" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
        </div>
        <ErrorBanner message={error} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.keep", "Keep job")}
          </Button>
          <Button variant="destructive" onClick={submit} disabled={busy || !reason.trim()} data-testid="job-cancel-confirm">
            {tSafe("cg3Jobs.cancelJob.confirm", "Cancel job")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Take deposit ───────────────────────────────────────────────────────────────

export function DepositDialog({ job, open, onClose, onDone }: ModalProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency } = useCurrency();
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestKey] = useState(key);
  const submit = async () => {
    if (!amount || amount <= 0) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await takeDeposit(job.id, { amount, method, ...(reference.trim() ? { reference: reference.trim() } : {}) }, requestKey));
      onClose();
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Jobs.deposit.title", "Take a deposit")}</DialogTitle>
          <DialogDescription>{tSafe("cg3Jobs.deposit.help", "It is kept for {name} and taken off the bill at hand over.", { name: job.customer.name })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="deposit-amount">{tSafe("cg3Jobs.deposit.amount", "Amount")}</Label>
            <CurrencyNumberInput id="deposit-amount" currencySymbol={currency.symbol} value={amount} min={0} onValueChange={setAmount} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="deposit-method">{tSafe("cg3Jobs.deposit.method", "Paid by")}</Label>
            <NativeSelect id="deposit-method" value={method} onChange={(event) => setMethod(event.target.value)}>
              <option value="cash">{tSafe("cg3Jobs.deposit.cash", "Cash")}</option>
              <option value="card">{tSafe("cg3Jobs.deposit.card", "Card")}</option>
              <option value="bank">{tSafe("cg3Jobs.deposit.bank", "Bank transfer")}</option>
              <option value="mobile">{tSafe("cg3Jobs.deposit.mobile", "Mobile money")}</option>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="deposit-ref">{tSafe("cg3Jobs.deposit.reference", "Reference")}</Label>
            <Input id="deposit-ref" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={120} />
          </div>
          <ErrorBanner message={error} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("cg3Jobs.cancel", "Cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || !amount} data-testid="job-deposit-save">
            {tSafe("cg3Jobs.deposit.take", "Take deposit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
