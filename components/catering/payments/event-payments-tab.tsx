"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { useCateringDrawer } from "@/lib/catering/catering-drawer";
import {
  CHARGE_CODES,
  DESK_METHODS,
  cGet,
  cPost,
  cPut,
  num,
  requestKey,
  type BillPreview,
  type CancelPreview,
  type ChargeCode,
  type CloseResult,
  type DeskMethod,
  type EventPayments,
  type Instalment,
  type ReceiptRow,
} from "./money-api";

/**
 * BT Catering C2 (D-806): the event page's "Payments" tab (C1's `catering/events/[id]` mounts it): the instalments built from the
 * accepted terms and what came for each, a payment taken at the desk (Catering port: no pay links), the plan changed or an
 * instalment waived, the refunds a cancellation left owed (paid back here), the money joined to nothing, and the two dialogs:
 * the cancellation (its figures from Settings → Catering's steps; C1's cancel settles it) and the final bill.
 *
 * Posmic D-817 (the 7 Dec QA walk): a payment, the final bill's tenders and a refund go into the drawer open at this device
 * (C6); a closed or cancelled event asks for nothing more (C8) and the page's header is told (`onChanged`); the final bill
 * shows its subtotal, service charge, VAT, total and what is left after the advance, "Paid now" filled with it (C11).
 */

const money = (value: string | number, currency: string) => `${num(value).toFixed(2)} ${currency}`;

function instalmentVariant(row: Instalment): "warning" | "success" | "neutral" | "danger" | "info" {
  if (row.status === "paid") return "success";
  if (row.status === "waived" || row.status === "closed" || row.status === "cancelled") return "neutral";
  if (row.overdue) return "danger";
  return row.status === "part_paid" ? "info" : "warning";
}

export default function EventPaymentsTab({ eventId, onChanged }: { eventId: string; onChanged?: () => void }) {
  const t = useTranslations("catering.c2");
  const [data, setData] = useState<EventPayments | null>(null);
  const [loading, setLoading] = useState(true);
  const [take, setTake] = useState<Instalment | "any" | null>(null);
  const [waive, setWaive] = useState<Instalment | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [payBack, setPayBack] = useState<ReceiptRow | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await cGet<EventPayments>(`/events/${eventId}/payments`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [eventId, t]);

  useEffect(() => {
    void load();
  }, [load]);


  if (!data) return <p className="p-4 text-small text-ink-3">{loading ? t("loading") : t("loadFailed")}</p>;
  const c = data.currency;

  return (
    <div className="space-y-6">
      <section className="grid gap-3 sm:grid-cols-4">
        <Figure label={t("summary.contract")} value={money(data.contractTotal, c)} />
        <Figure label={t("summary.received")} value={money(data.received, c)} />
        <Figure label={t("summary.held")} value={money(data.held, c)} />
        <Figure label={data.status === "closed" ? t("summary.billDue") : t("summary.left")} value={money(data.left, c)} />
      </section>
      <p className="text-small">
        {data.advanceMet
          ? t("summary.advanceMet", { percent: data.minAdvancePercent })
          : t("summary.advanceShort", { percent: data.minAdvancePercent, amount: money(data.minAdvance, c) })}
      </p>

      <div className="flex flex-wrap gap-2">
        {data.can.take ? <Button size="sm" onClick={() => setTake("any")}>{t("take.button")}</Button> : null}
        {data.can.plan ? <Button size="sm" variant="secondary" onClick={() => setPlanOpen(true)}>{t("plan.button")}</Button> : null}
        {data.can.cancel ? <Button size="sm" variant="secondary" onClick={() => setCancelOpen(true)}>{t("cancel.button")}</Button> : null}
        {data.can.close ? <Button size="sm" onClick={() => setCloseOpen(true)}>{t("close.button")}</Button> : null}
        {data.saleId ? <Badge variant="success">{t("close.billed")}</Badge> : null}
      </div>

      <section>
        <h3 className="mb-2 font-medium">{t("instalments.title")}</h3>
        {data.instalments.length === 0 ? (
          <p className="text-small text-ink-3">{t("instalments.none")}</p>
        ) : (
          <table className="w-full text-small">
            <thead>
              <tr className="text-start text-ink-3">
                <th className="py-1">{t("instalments.label")}</th>
                <th>{t("instalments.due")}</th>
                <th className="text-end">{t("instalments.amount")}</th>
                <th className="text-end">{t("instalments.received")}</th>
                <th className="text-end">{t("instalments.left")}</th>
                <th>{t("instalments.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.instalments.map((row) => (
                <tr key={row.id} className="border-t border-border">
                  <td className="py-1">{row.label}</td>
                  <td>{row.dueDay}</td>
                  <td className="text-end">{money(row.amount, c)}</td>
                  <td className="text-end">{money(row.received, c)}</td>
                  <td className="text-end">{money(row.left, c)}</td>
                  <td>
                    <Badge variant={instalmentVariant(row)}>{row.overdue && (row.status === "due" || row.status === "part_paid") ? t("instalments.overdue") : t(`instalments.statuses.${row.status}`)}</Badge>
                    {row.waivedReason ? <span className="ms-1 text-ink-3">{row.waivedReason}</span> : null}
                  </td>
                  <td className="space-x-1 text-end">
                    {num(row.left) > 0 && (row.status === "due" || row.status === "part_paid") ? (
                      <>
                        {data.can.take ? <Button size="sm" variant="ghost" onClick={() => setTake(row)}>{t("take.short")}</Button> : null}
                        {data.can.waive ? <Button size="sm" variant="ghost" onClick={() => setWaive(row)}>{t("waive.button")}</Button> : null}
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <ReceiptList title={t("receipts.title")} rows={data.receipts} currency={c} empty={t("receipts.none")} />
      {data.refundsOwed.length ? (
        <ReceiptList title={t("refunds.title")} rows={data.refundsOwed} currency={c} action={data.can.take ? { label: t("refunds.payBack"), run: setPayBack } : undefined} />
      ) : null}
      {data.unlinked.length ? <ReceiptList title={t("unlinked.title")} hint={t("unlinked.hint")} rows={data.unlinked} currency={c} /> : null}

      {take ? <TakeDialog eventId={eventId} instalment={take === "any" ? null : take} currency={c} onClose={() => setTake(null)} onDone={(next) => { setData(next); setTake(null); onChanged?.(); }} /> : null}
      {waive ? <WaiveDialog eventId={eventId} instalment={waive} onClose={() => setWaive(null)} onDone={(next) => { setData(next); setWaive(null); }} /> : null}
      {planOpen ? <PlanDialog eventId={eventId} data={data} onClose={() => setPlanOpen(false)} onDone={(next) => { setData(next); setPlanOpen(false); }} /> : null}
      {payBack ? <PayBackDialog eventId={eventId} row={payBack} currency={c} onClose={() => setPayBack(null)} onDone={(next) => { setData(next); setPayBack(null); }} /> : null}
      {cancelOpen ? <CancelDialog eventId={eventId} onClose={() => setCancelOpen(false)} onDone={() => { setCancelOpen(false); void load(); onChanged?.(); }} /> : null}
      {closeOpen ? <CloseDialog eventId={eventId} onClose={() => setCloseOpen(false)} onDone={() => { setCloseOpen(false); void load(); onChanged?.(); }} /> : null}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-border p-3">
      <div className="text-small text-ink-3">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

function ReceiptList({ title, hint, rows, currency, empty, action }: { title: string; hint?: string; rows: ReceiptRow[]; currency: string; empty?: string; action?: { label: string; run: (row: ReceiptRow) => void } }) {
  const t = useTranslations("catering.c2");
  return (
    <section>
      <h3 className="mb-1 font-medium">{title}</h3>
      {hint ? <p className="mb-2 text-small text-ink-3">{hint}</p> : null}
      {rows.length === 0 ? (
        <p className="text-small text-ink-3">{empty}</p>
      ) : (
        <ul className="divide-y divide-border text-small">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>
                {row.createdAt.slice(0, 10)} · {money(row.amount, currency)} · {row.method ?? t(`receipts.kinds.${row.kind}`)}
                {row.receiptNumber ? ` · ${row.receiptNumber}` : ""}
                {row.reference ? ` · ${row.reference}` : ""}
              </span>
              <span className="space-x-1">
                <Badge variant={row.status === "received" ? "success" : row.status === "open" ? "info" : row.status === "unlinked" ? "warning" : "neutral"}>{t(`receipts.statuses.${row.status}`)}</Badge>
                {num(row.kept) > 0 ? <span className="text-ink-3">{t("receipts.kept", { amount: money(row.kept, currency) })}</span> : null}
                {num(row.applied) > 0 ? <span className="text-ink-3">{t("receipts.applied", { amount: money(row.applied, currency) })}</span> : null}
                {row.refundStatus ? (
                  <Badge variant={row.refundStatus === "done" ? "success" : row.refundStatus === "failed" ? "danger" : "warning"}>
                    {t(`refunds.statuses.${row.refundStatus}`, { amount: money(num(row.refundAmount) - num(row.refunded), currency) })}
                  </Badge>
                ) : null}
                {row.refundError ? <span className="text-status-danger-ink">{row.refundError}</span> : null}
                {action && row.refundStatus !== "done" && num(row.refundAmount) > num(row.refunded) ? <Button size="sm" variant="ghost" onClick={() => action.run(row)}>{action.label}</Button> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** D-817 (C6): which drawer the money goes into or comes out of, or that none is open at this device. */
function DrawerLine({ state }: { state: ReturnType<typeof useCateringDrawer> }) {
  const t = useTranslations("catering.c2");
  if (state.loading) return null;
  return state.drawer ? <p className="text-ink-3" data-testid="catering-drawer">{t("drawer.open", { number: state.drawer.number })}</p> : <p className="text-warning" data-testid="catering-drawer">{t("drawer.none")}</p>;
}

function MethodSelect({ value, onChange }: { value: DeskMethod; onChange: (value: DeskMethod) => void }) {
  const t = useTranslations("catering.c2");
  return (
    <NativeSelect aria-label={t("take.method")} value={value} onChange={(event) => onChange(event.target.value as DeskMethod)}>
      {DESK_METHODS.map((method) => (
        <option key={method} value={method}>{t(`methods.${method}`)}</option>
      ))}
    </NativeSelect>
  );
}

function TakeDialog({ eventId, instalment, currency, onClose, onDone }: { eventId: string; instalment: Instalment | null; currency: string; onClose: () => void; onDone: (next: EventPayments) => void }) {
  const t = useTranslations("catering.c2");
  const [amount, setAmount] = useState(instalment ? String(num(instalment.left)) : "");
  const [method, setMethod] = useState<DeskMethod>("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [key] = useState(() => requestKey("ctrpay"));
  const [busy, setBusy] = useState(false);
  const drawer = useCateringDrawer();

  async function save() {
    setBusy(true);
    try {
      onDone(await cPost<EventPayments>(`/events/${eventId}/payments`, { instalmentId: instalment?.id ?? null, amount, method, reference: reference || null, note: note || null, clientRequestId: key, registerSessionId: drawer.registerSessionId }));
      toast.success(t("take.done"));
    } catch (error) {
      toast.error(describeApiError(error, t("take.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{instalment ? t("take.titleFor", { label: instalment.label }) : t("take.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <label className="block">
            {t("take.amount", { currency })}
            <Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </label>
          <MethodSelect value={method} onChange={setMethod} />
          <Input aria-label={t("take.reference")} placeholder={t("take.reference")} value={reference} onChange={(event) => setReference(event.target.value)} />
          <Textarea aria-label={t("take.note")} placeholder={t("take.note")} value={note} onChange={(event) => setNote(event.target.value)} />
          <DrawerLine state={drawer} />
          <p className="text-ink-3">{t("take.hint")}</p>
          <Button disabled={busy || !(num(amount) > 0)} onClick={() => void save()}>{t("take.save")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function WaiveDialog({ eventId, instalment, onClose, onDone }: { eventId: string; instalment: Instalment; onClose: () => void; onDone: (next: EventPayments) => void }) {
  const t = useTranslations("catering.c2");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      onDone(await cPost<EventPayments>(`/events/${eventId}/schedule/${instalment.id}/waive`, { reason }));
    } catch (error) {
      toast.error(describeApiError(error, t("waive.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("waive.title", { label: instalment.label })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <Textarea aria-label={t("waive.reason")} placeholder={t("waive.reason")} value={reason} onChange={(event) => setReason(event.target.value)} />
          <Button disabled={busy || reason.trim().length < 3} onClick={() => void save()}>{t("waive.save")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlanDialog({ eventId, data, onClose, onDone }: { eventId: string; data: EventPayments; onClose: () => void; onDone: (next: EventPayments) => void }) {
  const t = useTranslations("catering.c2");
  const [rows, setRows] = useState(() => data.instalments.map((row) => ({ label: row.label, dueDay: row.dueDay, amount: String(num(row.amount)) })));
  const [busy, setBusy] = useState(false);
  const total = rows.reduce((sum, row) => sum + num(row.amount), 0);
  const matches = Math.abs(total - num(data.contractTotal)) < 0.005;
  const set = (index: number, patch: Partial<(typeof rows)[number]>) => setRows((current) => current.map((row, at) => (at === index ? { ...row, ...patch } : row)));

  async function save() {
    setBusy(true);
    try {
      onDone(await cPut<EventPayments>(`/events/${eventId}/schedule`, { instalments: rows.map((row) => ({ label: row.label || null, dueDay: row.dueDay, amount: row.amount })) }));
    } catch (error) {
      toast.error(describeApiError(error, t("plan.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("plan.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-small">
          {rows.map((row, index) => (
            <div key={index} className="flex gap-2">
              <Input aria-label={t("instalments.label")} value={row.label} onChange={(event) => set(index, { label: event.target.value })} />
              <Label className="sr-only" htmlFor={`catering-row-due-day-${index}`}>{t("instalments.due")}</Label>
              <DateField className="w-44 shrink-0" id={`catering-row-due-day-${index}`} value={row.dueDay} onChange={(day) => set(index, { dueDay: day })} />
              <Input aria-label={t("instalments.amount")} inputMode="decimal" value={row.amount} onChange={(event) => set(index, { amount: event.target.value })} />
              <Button size="sm" variant="ghost" disabled={rows.length <= 1} onClick={() => setRows((current) => current.filter((_, at) => at !== index))}>{t("plan.remove")}</Button>
            </div>
          ))}
          <Button size="sm" variant="secondary" disabled={rows.length >= 24} onClick={() => setRows((current) => [...current, { label: "", dueDay: current[current.length - 1]?.dueDay ?? "", amount: "0" }])}>{t("plan.add")}</Button>
          <p className={matches ? "text-ink-3" : "text-status-danger-ink"}>{t("plan.total", { total: money(total, data.currency), contract: money(data.contractTotal, data.currency) })}</p>
          <p className="text-ink-3">{t("plan.hint")}</p>
          <Button disabled={busy || !matches || rows.some((row) => !row.dueDay)} onClick={() => void save()}>{t("plan.save")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PayBackDialog({ eventId, row, currency, onClose, onDone }: { eventId: string; row: ReceiptRow; currency: string; onClose: () => void; onDone: (next: EventPayments) => void }) {
  const t = useTranslations("catering.c2");
  const [method, setMethod] = useState<DeskMethod>("cash");
  const [reference, setReference] = useState("");
  const [key] = useState(() => requestKey("ctrref"));
  const [busy, setBusy] = useState(false);
  const drawer = useCateringDrawer();

  async function save() {
    setBusy(true);
    try {
      onDone(await cPost<EventPayments>(`/events/${eventId}/payments/${row.id}/refund`, { method, reference: reference || null, clientRequestId: key, registerSessionId: drawer.registerSessionId }));
      toast.success(t("refunds.done"));
    } catch (error) {
      toast.error(describeApiError(error, t("refunds.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("refunds.dialogTitle", { amount: money(num(row.refundAmount) - num(row.refunded), currency) })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <MethodSelect value={method} onChange={setMethod} />
          <Input aria-label={t("take.reference")} placeholder={t("take.reference")} value={reference} onChange={(event) => setReference(event.target.value)} />
          <DrawerLine state={drawer} />
          <Button disabled={busy} onClick={() => void save()}>{t("refunds.payBack")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The cancellation: the figures are C2's (`catering.money.cancelPreview`); the cancel itself is C1's route (`POST
 * /api/v1/catering/events/:id/cancel`, which calls `settleCancellationInTx`), sent the reason and, when changed, what is kept.
 */
function CancelDialog({ eventId, onClose, onDone }: { eventId: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("catering.c2");
  const [preview, setPreview] = useState<CancelPreview | null>(null);
  const [reason, setReason] = useState("");
  const [keep, setKeep] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    cGet<CancelPreview>(`/events/${eventId}/cancel-preview`)
      .then((next) => {
        setPreview(next);
        setKeep(String(num(next.proposal)));
      })
      .catch((error: unknown) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [eventId, t]);

  async function save() {
    if (!preview) return;
    setBusy(true);
    try {
      const changed = Math.abs(num(keep) - num(preview.proposal)) >= 0.005;
      await cPost(`/events/${eventId}/cancel`, { reason, ...(changed ? { keepOverride: keep } : {}) });
      toast.success(t("cancel.done"));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("cancel.failed")));
    } finally {
      setBusy(false);
    }
  }

  const c = preview?.currency ?? "";
  const keptNow = preview ? Math.min(num(keep), num(preview.held)) : 0;
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("cancel.title")}</DialogTitle>
        </DialogHeader>
        {preview ? (
          <div className="space-y-3 text-small">
            <p>{t("cancel.step", { days: preview.daysLeft, day: preview.day, percent: preview.percent })}</p>
            <p>{t("cancel.held", { amount: money(preview.held, c) })}</p>
            <p>{t("cancel.proposal", { amount: money(preview.proposal, c) })}</p>
            {preview.canOverride ? (
              <label className="block">
                {t("cancel.keep", { currency: c })}
                <Input inputMode="decimal" value={keep} onChange={(event) => setKeep(event.target.value)} />
              </label>
            ) : null}
            <p className="font-medium">{t("cancel.refund", { amount: money(Math.max(0, num(preview.held) - keptNow), c) })}</p>
            <p className="text-ink-3">{t("cancel.hint")}</p>
            <Textarea aria-label={t("cancel.reason")} placeholder={t("cancel.reason")} value={reason} onChange={(event) => setReason(event.target.value)} />
            <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={() => void save()}>{t("cancel.save")}</Button>
          </div>
        ) : (
          <p className="text-small text-ink-3">{t("loading")}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CloseDialog({ eventId, onClose, onDone }: { eventId: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("catering.c2");
  const [bill, setBill] = useState<BillPreview | null>(null);
  const [charges, setCharges] = useState<Array<{ code: ChargeCode; label: string; amount: string }>>([]);
  const [servicePercent, setServicePercent] = useState("");
  const [serviceTaxed, setServiceTaxed] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payKind, setPayKind] = useState<DeskMethod>("cash");
  const [payTouched, setPayTouched] = useState(false);
  const [onAccount, setOnAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const drawer = useCateringDrawer();

  useEffect(() => {
    cGet<BillPreview>(`/events/${eventId}/bill`)
      .then(setBill)
      .catch((error: unknown) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [eventId, t]);

  // D-817 (C11): the bill's figures, as the sale will work them (the charges added here at the lines' VAT rate: an estimate).
  const c = bill?.currency ?? "";
  const extra = charges.reduce((sum, charge) => sum + num(charge.amount), 0);
  const rate = num(bill?.taxRate ?? 0);
  const inclusive = bill?.pricesIncludeTax === true;
  const subtotal = bill ? num(bill.subtotal) + extra : 0;
  const net = inclusive && rate > 0 ? subtotal / (1 + rate / 100) : subtotal;
  const service = num(servicePercent) > 0 ? Math.round(net * num(servicePercent)) / 100 : 0;
  const vat = (net * rate) / 100 + (serviceTaxed ? (service * rate) / 100 : 0);
  const total = Math.round((net + service + vat) * 100) / 100;
  const due = bill ? Math.max(0, Math.round((total - num(bill.advanceHeld)) * 100) / 100) : 0;
  useEffect(() => {
    if (!payTouched) setPayAmount(due > 0 ? due.toFixed(2) : "");
  }, [due, payTouched]);

  async function save() {
    setBusy(true);
    try {
      const result = await cPost<CloseResult>(`/events/${eventId}/close`, {
        charges: charges.filter((charge) => num(charge.amount) > 0).map((charge) => ({ code: charge.code, label: charge.label || null, amount: charge.amount })),
        serviceCharge: num(servicePercent) > 0 ? { percent: num(servicePercent), taxed: serviceTaxed } : null,
        payments: num(payAmount) > 0 ? [{ kind: payKind, amount: payAmount }] : [],
        onAccount,
        registerSessionId: num(payAmount) > 0 ? drawer.registerSessionId : null,
      });
      toast.success(t("close.done", { number: result.saleNumber, due: num(result.due).toFixed(2) }));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("close.failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("close.title")}</DialogTitle>
        </DialogHeader>
        {bill ? (
          <div className="space-y-3 text-small">
            {!bill.closable ? <p className="text-status-danger-ink">{bill.why}</p> : null}
            <ul className="divide-y divide-border">
              {bill.lines.map((line, index) => (
                <li key={index} className="flex justify-between py-1">
                  <span>{line.label} × {num(line.qty)}</span>
                  <span>{money(line.amount, c)}</span>
                </li>
              ))}
            </ul>
            {charges.map((charge, index) => (
              <div key={index} className="flex gap-2">
                <NativeSelect aria-label={t("close.chargeCode")} value={charge.code} onChange={(event) => setCharges((current) => current.map((row, at) => (at === index ? { ...row, code: event.target.value as ChargeCode } : row)))}>
                  {CHARGE_CODES.map((code) => (
                    <option key={code} value={code}>{t(`close.charges.${code}`)}</option>
                  ))}
                </NativeSelect>
                <Input aria-label={t("close.chargeLabel")} placeholder={t("close.chargeLabel")} value={charge.label} onChange={(event) => setCharges((current) => current.map((row, at) => (at === index ? { ...row, label: event.target.value } : row)))} />
                <Input aria-label={t("instalments.amount")} inputMode="decimal" value={charge.amount} onChange={(event) => setCharges((current) => current.map((row, at) => (at === index ? { ...row, amount: event.target.value } : row)))} />
              </div>
            ))}
            <Button size="sm" variant="secondary" onClick={() => setCharges((current) => [...current, { code: "transport", label: "", amount: "" }])}>{t("close.addCharge")}</Button>
            <div className="flex items-center gap-2">
              <Input className="w-24" aria-label={t("close.servicePercent")} placeholder={t("close.servicePercent")} inputMode="decimal" value={servicePercent} onChange={(event) => setServicePercent(event.target.value)} />
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={serviceTaxed} onChange={(event) => setServiceTaxed(event.target.checked)} />
                {t("close.serviceTaxed")}
              </label>
            </div>
            <dl className="space-y-1 rounded border border-border p-2" data-testid="catering-bill-figures">
              <div className="flex justify-between"><dt>{t("close.subtotal")}</dt><dd>{money(subtotal, c)}</dd></div>
              {service > 0 ? <div className="flex justify-between"><dt>{t("close.serviceAmount", { percent: num(servicePercent) })}</dt><dd>{money(service, c)}</dd></div> : null}
              <div className="flex justify-between"><dt>{inclusive ? t("close.vatIncluded", { rate }) : t("close.vat", { rate })}</dt><dd>{money(vat, c)}</dd></div>
              <div className="flex justify-between font-medium"><dt>{t("close.total")}</dt><dd>{money(total, c)}</dd></div>
              <div className="flex justify-between"><dt>{t("close.advanceLess")}</dt><dd>− {money(bill.advanceHeld, c)}</dd></div>
              <div className="flex justify-between font-semibold"><dt>{t("close.due")}</dt><dd>{money(due, c)}</dd></div>
            </dl>
            <p className="text-ink-3">{t("close.figuresNote")}</p>
            <div className="flex gap-2">
              <Input aria-label={t("close.payNow")} placeholder={t("close.payNow")} inputMode="decimal" value={payAmount} onChange={(event) => { setPayTouched(true); setPayAmount(event.target.value); }} />
              <MethodSelect value={payKind} onChange={setPayKind} />
            </div>
            {num(payAmount) > 0 ? <DrawerLine state={drawer} /> : null}
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={onAccount} onChange={(event) => setOnAccount(event.target.checked)} />
              {t("close.onAccount")}
            </label>
            <p className="text-ink-3">{t("close.hint")}</p>
            <Button disabled={busy || !bill.closable} onClick={() => void save()}>{t("close.save")}</Button>
          </div>
        ) : (
          <p className="text-small text-ink-3">{t("loading")}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
