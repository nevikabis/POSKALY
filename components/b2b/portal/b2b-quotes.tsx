"use client";

import { useState } from "react";
import { useLocale } from "next-intl";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleX } from "@/components/icons/i/circle-x";
import { Clock } from "@/components/icons/filled/clock";
import { FileText } from "@/components/icons/i/file-text";
import { MessageSquareQuote } from "@/components/icons/filled/message-square-quote";
import { Send } from "@/components/icons/filled/send";
import type { LucideIcon } from "@/components/icons/types";
import Link from "@/components/language/link";
import { StatusMark } from "@/components/patterns/status-mark";
import { PublicDocumentCard, PublicStateCard } from "@/components/patterns/public-page";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import type { StatusEntry } from "@/lib/status-registry";
import { describeApiError } from "@/lib/api/client";
import { b2b, dayText, money, num, PUBLIC, refusalCode } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { useRouter } from "@/hooks/use-locale-navigation";
import { B2bPage, useB2b } from "./b2b-provider";
import { usePublicGet } from "./use-public-get";

interface QuoteRow {
  id: string;
  kind: "quotation" | "request";
  number: string;
  date: string;
  validUntil: string | null;
  total: number | null;
  currency: string;
  status: string;
}

interface QuoteDetail extends QuoteRow {
  lines: Array<{ name: string; sku: string | null; qty: number; unitPrice: number; amount: number }>;
  subtotal: number;
  taxTotal: number;
  note: string | null;
  canAccept: boolean;
  needsApproval: boolean;
}

const QUOTE_STATUS: Record<string, { family: StatusEntry["family"]; icon: LucideIcon }> = {
  sent: { family: "info", icon: Send },
  accepted: { family: "success", icon: CircleCheck },
  converted: { family: "success", icon: CircleCheck },
  declined: { family: "neutral", icon: CircleX },
  expired: { family: "warning", icon: Clock },
  quote_requested: { family: "info", icon: MessageSquareQuote },
};

function QuoteStatus({ status, look = "cell" }: { status: string; look?: "cell" | "pill" }) {
  const bt = useB2bText();
  const known = QUOTE_STATUS[status] ?? { family: "neutral" as const, icon: FileText };
  const label =
    status === "sent" ? bt("quotes.sent", "Sent") : status === "accepted" ? bt("quotes.accepted", "Accepted") : status === "converted" ? bt("quotes.converted", "Ordered") : status === "declined" ? bt("quotes.declined", "Declined") : status === "expired" ? bt("quotes.expired", "Expired") : bt("status.quoteRequested", "Quote requested");
  return <StatusMark entry={{ ...known, labelKey: `cg3B2b.quotes.${status}` }} look={look} label={label} />;
}

/** CG3 W3-T10 (COM-B8): quotes sent to the company and quote requests waiting for an answer. */
export function B2bQuotes() {
  const bt = useB2bText();
  const locale = useLocale();
  const list = usePublicGet<{ items: QuoteRow[] }>(`${PUBLIC}/quotes`);
  return (
    <B2bPage width="regular" title={bt("nav.quotes", "Quotes")}>
      <div className="flex flex-col gap-4" data-testid="b2b-quotes">
        <h1 className="text-title-1">{bt("nav.quotes", "Quotes")}</h1>
        {list.status === "loading" ? <Skeleton className="h-40 w-full rounded-card" /> : null}
        {list.status === "error" || list.status === "forbidden" ? <PublicStateCard kind="error" actions={<Button variant="secondary" onClick={list.reload}>{bt("common.tryAgain", "Try again")}</Button>} /> : null}
        {list.status === "ready" && list.data.items.length === 0 ? <EmptyState kind="empty" icon={<FileText aria-hidden />} title={bt("quotes.empty", "Quotes you ask for show here")} primary={<Button asChild variant="secondary"><Link href="/b2b/catalogue">{bt("quotes.browse", "Browse the catalogue")}</Link></Button>} /> : null}
        {list.status === "ready" && list.data.items.length > 0 ? (
          <ul className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
            {list.data.items.map((quote) => (
              <li key={`${quote.kind}-${quote.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                {quote.kind === "quotation" ? <Link href={`/b2b/quotes/${quote.id}`} className="font-mono text-small text-action-ink hover:underline">{quote.number}</Link> : <span className="font-mono text-small">{quote.number}</span>}
                <span className="text-small text-ink-3">{dayText(quote.date, locale)}</span>
                {quote.validUntil ? <span className="text-small text-ink-3">{bt("quotes.validUntil", "Valid until {date}", { date: dayText(quote.validUntil, locale) })}</span> : null}
                <span className="ms-auto tabular-nums">{quote.total !== null ? money(quote.total, quote.currency) : ""}</span>
                <QuoteStatus status={quote.status} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </B2bPage>
  );
}

/** CG3 W3-T10 (COM-B8): one quote as a K16 document card: lines, totals, "Accept and order". */
export function B2bQuoteDetail({ id }: { id: string }) {
  const bt = useB2bText();
  const locale = useLocale();
  const b = useB2b();
  const router = useRouter();
  const data = usePublicGet<QuoteDetail>(`${PUBLIC}/quotes/${id}`);
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    setBusy(true);
    try {
      const answer = await b2b<{ kind: "order"; number: string } | { kind: "approval"; number: string; approvers: string[] }>(`${PUBLIC}/quotes/${id}/accept`, { method: "POST", body: {} });
      toast.success(answer.kind === "order" ? bt("cart.placed", "Order {number} placed", { number: answer.number }) : bt("cart.sentForApproval", "Sent to {name} for approval", { name: answer.approvers.join(", ") || bt("cart.anApprover", "an approver") }));
      router.push("/b2b/orders");
    } catch (error) {
      toast.error(refusalCode(error) === "QUOTATION_EXPIRED" ? bt("quotes.expiredAccept", "This quote has expired. Ask for a new one.") : describeApiError(error, bt("quotes.acceptFailed", "The quote was not accepted.")));
      data.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <B2bPage width="regular" title={bt("nav.quotes", "Quotes")}>
      {data.status === "loading" ? <Skeleton className="mx-auto h-64 w-full max-w-[560px] rounded-card" /> : null}
      {data.status === "error" || data.status === "forbidden" ? <PublicStateCard kind={data.status === "error" && data.code === "NOT_FOUND" ? "not_found" : "error"} /> : null}
      {data.status === "ready" ? (
        <PublicDocumentCard
          title={bt("quotes.title", "Quote {number}", { number: data.data.number })}
          meta={`${b.storeName} · ${dayText(data.data.date, locale)}`}
          primary={data.data.canAccept ? <Button size="lg" disabled={busy} onClick={() => void accept()}>{data.data.needsApproval ? bt("quotes.acceptForApproval", "Accept and send for approval") : bt("quotes.accept", "Accept and order")}</Button> : undefined}
          expiresOn={data.data.validUntil ? dayText(data.data.validUntil, locale) : undefined}
        >
          <div className="flex items-center justify-between"><QuoteStatus status={data.data.status} look="pill" /></div>
          <ul className="divide-y divide-border">
            {data.data.lines.map((line, index) => (
              <li key={index} className="flex justify-between gap-3 py-2 text-body">
                <span>{line.name} <span className="text-ink-3">× {num(line.qty)}</span></span>
                <span className="tabular-nums">{money(line.amount, data.data.currency)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 text-small">
            <div className="flex justify-between"><dt className="text-ink-2">{bt("cart.subtotal", "Subtotal")}</dt><dd className="tabular-nums">{money(data.data.subtotal, data.data.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-2">{bt("cart.tax", "Tax")}</dt><dd className="tabular-nums">{money(data.data.taxTotal, data.data.currency)}</dd></div>
            <div className="flex justify-between border-t border-border pt-2 text-body font-medium"><dt>{bt("cart.total", "Total")}</dt><dd className="tabular-nums">{money(data.data.total ?? 0, data.data.currency)}</dd></div>
          </dl>
          {data.data.status === "expired" ? <p className="text-small text-status-warning-ink">{bt("quotes.expiredOn", "This quote expired on {date}", { date: dayText(data.data.validUntil, locale) })}</p> : null}
          {data.data.note ? <p className="rounded-control bg-subtle p-3 text-small">{data.data.note}</p> : null}
        </PublicDocumentCard>
      ) : null}
    </B2bPage>
  );
}
