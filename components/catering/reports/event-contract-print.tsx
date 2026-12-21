"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, fmtDay, fmtQty, fmtTime, num, type EventContractData } from "../logistics/logistics-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * BT Catering C4 (D-808): the customer's contract on A4: the business and the customer, the sessions (day, time, venue,
 * guests), the accepted quotation's snapshot (its lines, terms and total), the instalments with their dates, and what is kept
 * if the booking is cancelled (Settings → Catering's steps), with places for both to sign. Before a quotation was accepted it
 * says so and prints the contract total only.
 */
export function EventContractPrint({ eventId }: { eventId: string }) {
  const t = useTranslations("catering.c4.prints");
  const formatMoney = useCurrencyFormatter();
  const fmtMoney = (value: string | number | null | undefined) => formatMoney(num(value));
  const [contract, setContract] = useState<EventContractData | null>(null);

  useEffect(() => {
    cGet<EventContractData>(`/reports/events/${eventId}/contract`)
      .then(setContract)
      .catch((error: unknown) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [eventId, t]);

  if (!contract) return <Skeleton className="m-4 h-96" />;
  const { business, event, terms } = contract;
  const total = terms ? terms.total : event.contractTotal;
  const due = contract.instalments.filter((row) => !row.waived);

  return (
    <div className="flex flex-col items-center gap-4 p-4 print:p-0">
      <style>{"@media print { @page { size: A4; margin: 14mm; } body { background: white !important; } }"}</style>
      <div className="flex gap-2 print:hidden">
        <Button asChild size="sm" variant="ghost">
          <Link href={`/catering/events/${eventId}`}>{t("back")}</Link>
        </Button>
        <Button size="sm" onClick={() => window.print()}>
          {t("print")}
        </Button>
      </div>
      <article className="w-full max-w-[800px] bg-white p-8 text-small text-black print:p-0 print:shadow-none" data-testid="catering-contract">
        <header className="flex items-start justify-between border-b border-black pb-3">
          <div>
            <h2 className="text-lg font-semibold">{business.name}</h2>
            <p>{[business.address, business.phone, business.email].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="text-end">
            <h2 className="text-base font-semibold">{t("contract.title")}</h2>
            <p>{event.number}</p>
            <p>{t("printedOn", { day: fmtDay(contract.printedOn) })}</p>
          </div>
        </header>

        <section className="py-3">
          <p>
            <b>{t("customer")}:</b> {event.customerName ?? event.contactName ?? "—"}
            {event.customerPhone || event.contactPhone ? ` · ${event.customerPhone ?? event.contactPhone}` : ""}
          </p>
          <p>
            <b>{t("occasion")}:</b> {event.eventType ?? "—"}
          </p>
        </section>

        <section className="py-2">
          <h3 className="font-semibold">{t("contract.sessions")}</h3>
          <table className="w-full">
            <tbody>
              {contract.sessions.map((session) => (
                <tr key={session.id} className="align-top">
                  <td className="pe-2">{session.name}</td>
                  <td className="pe-2">
                    {fmtDay(session.serveDate)}
                    {session.serveAt ? ` · ${fmtTime(session.serveAt)}` : ""}
                  </td>
                  <td className="pe-2">{[session.venue, session.address].filter(Boolean).join(", ") || "—"}</td>
                  <td className="text-end">{t("guestsLine", { expected: session.guestsExpected ?? 0, guaranteed: session.guestsGuaranteed ?? 0 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="py-2">
          <h3 className="font-semibold">{t("contract.items")}</h3>
          {!terms ? <p>{t("contract.noTerms")}</p> : null}
          {terms && terms.lines.length > 0 ? (
            <table className="w-full">
              <thead>
                <tr className="border-b border-black">
                  <th className="text-start font-medium">{t("contract.description")}</th>
                  <th className="text-end font-medium">{t("contract.qty")}</th>
                  <th className="text-end font-medium">{t("contract.unitPrice")}</th>
                  <th className="text-end font-medium">{t("contract.amount")}</th>
                </tr>
              </thead>
              <tbody>
                {terms.lines.map((line, index) => (
                  <tr key={index}>
                    <td>{line.description}</td>
                    <td className="text-end tabular-nums">{line.qty === null ? "" : fmtQty(line.qty)}</td>
                    <td className="text-end tabular-nums">{line.unitPrice === null ? "" : fmtMoney(line.unitPrice)}</td>
                    <td className="text-end tabular-nums">{line.amount === null ? "" : fmtMoney(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p className="mt-2 text-end text-base font-semibold">{t("contract.total", { amount: fmtMoney(total) })}</p>
        </section>

        {due.length > 0 ? (
          <section className="py-2">
            <h3 className="font-semibold">{t("contract.instalments")}</h3>
            <table className="w-full">
              <tbody>
                {due.map((row, index) => (
                  <tr key={index}>
                    <td>{t("contract.instalment", { n: index + 1 })}</td>
                    <td>{t("contract.dueOn", { day: fmtDay(row.dueDate) })}</td>
                    <td className="text-end tabular-nums">{fmtMoney(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        {contract.cancelSteps.length > 0 ? (
          <section className="py-2">
            <h3 className="font-semibold">{t("contract.cancellation")}</h3>
            <ul className="list-disc ps-5">
              {contract.cancelSteps.map((step) => (
                <li key={step.daysBefore}>
                  {step.daysBefore > 0 ? t("contract.cancelStep", { days: step.daysBefore, percent: num(step.keepPercent) }) : t("contract.cancelLast", { percent: num(step.keepPercent) })}
                </li>
              ))}
            </ul>
            <p className="mt-1">{t("contract.cancelNote")}</p>
          </section>
        ) : null}

        {terms?.text ? (
          <section className="py-2">
            <h3 className="font-semibold">{t("contract.terms")}</h3>
            <p className="whitespace-pre-line">{terms.text}</p>
          </section>
        ) : null}

        <footer className="mt-10 grid grid-cols-2 gap-10 text-center">
          <div className="border-t border-black pt-1">{t("contract.signCustomer")}</div>
          <div className="border-t border-black pt-1">{t("contract.signBusiness", { name: business.name })}</div>
        </footer>
      </article>
    </div>
  );
}
