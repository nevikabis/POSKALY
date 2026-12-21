"use client";

import { useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { PublicStateCard } from "@/components/patterns/public-page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { b2b, dayText, money, PUBLIC, refusalCode } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage } from "./b2b-provider";
import { usePublicGet } from "./use-public-get";

interface StatementWire {
  currency: string;
  balanceDue: number;
  overdueAmount: number;
  credit: { available: number; limit: number };
  aging: Array<{ bucket: "current" | "d1_30" | "d31_60" | "d61_90" | "over_90"; amount: number }>;
  invoices: Array<{ id: string; number: string; date: string; dueOn: string; lateDays: number; total: number; paid: number; due: number }>;
  creditNotes: Array<{ id: string; number: string; date: string; total: number; saleNumber: string }>;
  payments: Array<{ id: string; number: string; date: string; amount: number }>;
  canPay: boolean;
  payOnline: boolean;
}

/**
 * CG3 W3-T10 (COM-B10): what the company owes, what is late, and paying it: the key figure, the aging strip, then
 * Invoices · Credit notes · Payments. Ticking invoices opens a bulk bar ("Pay 3 invoices · Br 36,000.00") whose Primary
 * goes to the business's online payment page (one invoice pays that sale; several pay their sum on the company's dues).
 */
export function B2bStatement() {
  const bt = useB2bText();
  const locale = useLocale();
  const data = usePublicGet<StatementWire>(`${PUBLIC}/statement`);
  const [tab, setTab] = useState<"invoices" | "creditNotes" | "payments">("invoices");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const statement = data.status === "ready" ? data.data : null;
  const selected = useMemo(() => (statement ? statement.invoices.filter((invoice) => picked.has(invoice.id)) : []), [statement, picked]);
  const selectedTotal = selected.reduce((sum, invoice) => sum + invoice.due, 0);
  const fmt = (value: number) => money(value, statement?.currency);
  const bucketWord = (bucket: string) => ({ current: bt("statement.current", "Current"), d1_30: "1–30", d31_60: "31–60", d61_90: "61–90", over_90: bt("statement.over90", "Over 90") })[bucket] ?? bucket;

  const pay = async () => {
    setBusy(true);
    try {
      const answer = await b2b<{ payUrl: string }>(`${PUBLIC}/statement/pay`, { method: "POST", body: { saleIds: selected.map((invoice) => invoice.id) } });
      window.location.assign(answer.payUrl);
    } catch (error) {
      toast.error(refusalCode(error) === "ONLINE_PAYMENTS_OFF" ? bt("statement.payOff", "This business does not take payments online. Pay by your usual way.") : describeApiError(error, bt("statement.payFailed", "The payment page could not be opened.")));
      setBusy(false);
    }
  };

  return (
    <B2bPage width="regular" title={bt("nav.statement", "Statement")}>
      <div className="flex flex-col gap-6" data-testid="b2b-statement">
        <h1 className="text-title-1">{bt("nav.statement", "Statement")}</h1>
        {data.status === "loading" ? <Skeleton className="h-64 w-full rounded-card" /> : null}
        {data.status === "error" || data.status === "forbidden" ? <PublicStateCard kind="error" actions={<Button variant="secondary" onClick={data.reload}>{bt("common.tryAgain", "Try again")}</Button>} /> : null}
        {statement ? (
          <>
            <section className="flex flex-col gap-1 rounded-card border border-border bg-card p-5 shadow-card">
              <p className="text-small text-ink-3">{bt("statement.balanceDue", "Balance due")}</p>
              <p className="text-figure-l tabular-nums">{fmt(statement.balanceDue)}</p>
              {statement.overdueAmount > 0 ? (
                <p className="flex items-center gap-1.5 text-small text-status-danger-ink"><TriangleAlert aria-hidden className="size-4" />{bt("statement.overdue", "{amount} overdue", { amount: fmt(statement.overdueAmount) })}</p>
              ) : null}
              {statement.credit.limit > 0 ? <p className="text-small text-ink-2">{bt("statement.credit", "Credit available {amount} of {limit}", { amount: fmt(statement.credit.available), limit: fmt(statement.credit.limit) })}</p> : null}
            </section>
            {/* E-C-2 (B5): the aging grid only when something is owed; five "0.00" cells say nothing. */}
            {statement.aging.some((bucket) => bucket.amount > 0) ? (
              <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border shadow-card sm:grid-cols-5">
                {statement.aging.map((bucket) => (
                  <div key={bucket.bucket} className="bg-card px-4 py-3">
                    <dt className="text-caption text-ink-3">{bucketWord(bucket.bucket)}</dt>
                    <dd className="tabular-nums">{fmt(bucket.amount)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
              <TabsList aria-label={bt("nav.statement", "Statement")}>
                <TabsTrigger value="invoices">{bt("statement.invoices", "Invoices")}</TabsTrigger>
                <TabsTrigger value="creditNotes">{bt("statement.creditNotes", "Credit notes")}</TabsTrigger>
                <TabsTrigger value="payments">{bt("statement.payments", "Payments")}</TabsTrigger>
              </TabsList>
            </Tabs>
            {tab === "invoices" ? (
              statement.invoices.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-card border border-border bg-card p-8 text-center shadow-card">
                  <CircleCheck aria-hidden className="size-8 text-status-success-ink" />
                  <p className="text-body font-medium">{bt("statement.allPaid", "You are all paid up")}</p>
                </div>
              ) : (
                <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
                  {statement.invoices.map((invoice) => (
                    <li key={invoice.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                      {statement.canPay && statement.payOnline ? (
                        <Checkbox aria-label={bt("statement.select", "Select invoice {number}", { number: invoice.number })} checked={picked.has(invoice.id)} onCheckedChange={(value) => setPicked((current) => { const next = new Set(current); if (value === true) next.add(invoice.id); else next.delete(invoice.id); return next; })} />
                      ) : null}
                      <span className="font-mono text-small">{invoice.number}</span>
                      <span className="text-small text-ink-3">{dayText(invoice.date, locale)}</span>
                      <span className={`text-small ${invoice.lateDays > 0 ? "text-status-danger-ink" : "text-ink-3"}`}>
                        {invoice.lateDays > 0 ? bt("statement.daysLate", "{n} days late", { n: invoice.lateDays }) : bt("statement.dueOn", "Due {date}", { date: dayText(invoice.dueOn, locale) })}
                      </span>
                      <span className="ms-auto text-end tabular-nums">{fmt(invoice.due)}</span>
                      <span className="w-full text-end text-caption text-ink-3">{bt("statement.ofTotal", "of {total}, paid {paid}", { total: fmt(invoice.total), paid: fmt(invoice.paid) })}</span>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
            {tab === "creditNotes" ? (
              <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
                {statement.creditNotes.length === 0 ? <li className="px-4 py-6 text-center text-small text-ink-2">{bt("statement.noCreditNotes", "No credit notes")}</li> : null}
                {statement.creditNotes.map((note) => (
                  <li key={note.id} className="flex flex-wrap items-center gap-x-4 px-4 py-3">
                    <span className="font-mono text-small">{note.number}</span>
                    <span className="text-small text-ink-3">{dayText(note.date, locale)} · {note.saleNumber}</span>
                    <span className="ms-auto tabular-nums">−{fmt(note.total)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {tab === "payments" ? (
              <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
                {statement.payments.length === 0 ? <li className="px-4 py-6 text-center text-small text-ink-2">{bt("statement.noPayments", "No payments yet")}</li> : null}
                {statement.payments.map((payment) => (
                  <li key={payment.id} className="flex flex-wrap items-center gap-x-4 px-4 py-3">
                    <span className="font-mono text-small">{payment.number}</span>
                    <span className="text-small text-ink-3">{dayText(payment.date, locale)}</span>
                    <span className="ms-auto tabular-nums">{fmt(payment.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {selected.length > 0 ? (
              <div className="sticky bottom-0 z-20 -mx-4 flex items-center justify-between gap-3 border-t border-border bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:mx-0 sm:rounded-card sm:border sm:shadow-card">
                <span className="text-small text-ink-2">{bt("statement.selected", "{n} selected", { n: selected.length })}</span>
                <Button disabled={busy} onClick={() => void pay()}>{bt("statement.pay", "Pay {n} invoices · {amount}", { n: selected.length, amount: fmt(selectedTotal) })}</Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </B2bPage>
  );
}
