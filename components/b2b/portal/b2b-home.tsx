"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import Link from "@/components/language/link";
import { StatusMark } from "@/components/patterns/status-mark";
import { PublicStateCard } from "@/components/patterns/public-page";
import { EmptyState } from "@/components/common/empty-state";
import { Button, PlainButton } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SALES_ORDER_STATUS } from "@/components/sales-orders/status";
import { b2b, dayText, money, PUBLIC } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage, useB2b } from "./b2b-provider";
import { orderWords } from "./b2b-order-words";
import type { OrderRowWire } from "./b2b-wire";

interface HomeWire {
  company: { id: string; name: string };
  contact: { name: string };
  role: "buyer" | "approver" | "viewer";
  attention: { approvalsWaiting: number; cartCount: number; overdueInvoices: number };
  balance: { due: number; invoices: number; overdue: number; overdueAmount: number; currency: string };
  recentOrders: OrderRowWire[];
  prices: { listNames: string[]; tierFromQty: number | null };
}

/**
 * CG3 W3-T10 (COM-B3): the home page. E-C-8 (W6-T2): one header with the greeting and "Start an order", the balance as one
 * line of figures, what needs attention only when something does, recent orders as a list (with its own empty state) and
 * the company's price lists as a line of text: four one-line cards became one page.
 */
export function B2bHome() {
  const bt = useB2bText();
  const locale = useLocale();
  const b = useB2b();
  const [home, setHome] = useState<HomeWire | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      setHome(await b2b<HomeWire>(`${PUBLIC}/home`));
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? bt("home.morning", "Good morning, {name}", { name: b.me.contactName }) : hour < 18 ? bt("home.afternoon", "Good afternoon, {name}", { name: b.me.contactName }) : bt("home.evening", "Good evening, {name}", { name: b.me.contactName });
  const words = orderWords(bt);
  const attention = home ? home.attention.approvalsWaiting > 0 || home.attention.cartCount > 0 || home.attention.overdueInvoices > 0 : false;

  return (
    <B2bPage title={bt("nav.home", "Home")}>
      <div className="flex flex-col gap-6" data-testid="b2b-home">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-title-1">{greeting}</h1>
            <p className="text-body text-ink-2">{bt("home.orderingFor", "Ordering for {company}", { company: b.me.companyName })}</p>
          </div>
          {b.canOrder ? (
            <Button asChild size="lg">
              <Link href="/b2b/catalogue">
                {bt("home.startOrder", "Start an order")}
                <ArrowRight aria-hidden className="size-4" />
              </Link>
            </Button>
          ) : null}
        </header>
        {failed ? <PublicStateCard kind="error" onRetry={() => void load()} /> : null}
        {!home && !failed ? (
          <div className="flex flex-col gap-4" aria-busy="true">
            <Skeleton className="h-20 w-full rounded-card" />
            <Skeleton className="h-40 w-full rounded-card" />
          </div>
        ) : null}
        {home ? (
          <>
            <section aria-label={bt("home.balance", "Balance due")} className="flex flex-wrap items-end justify-between gap-4 border-y border-border py-4">
              <div className="flex flex-col gap-1">
                <p className="text-small text-ink-2">{bt("home.balance", "Balance due")}</p>
                <p className="text-figure-l tabular-nums">{money(home.balance.due, home.balance.currency)}</p>
                <p className="text-small text-ink-2">
                  {bt("home.invoices", "{n} invoices", { n: home.balance.invoices })}
                  {home.balance.overdue > 0 ? ` · ${bt("home.overdueCount", "{n} overdue", { n: home.balance.overdue })}` : ""}
                </p>
              </div>
              <Button asChild variant="secondary">
                <Link href="/b2b/statement">{bt("home.viewStatement", "View statement")}</Link>
              </Button>
            </section>
            {attention ? (
              <section className="flex flex-col gap-2">
                <h2 className="text-title-3">{bt("home.attention", "Needs your attention")}</h2>
                {home.attention.approvalsWaiting > 0 ? (
                  <Link href="/b2b/approvals" className="flex items-center gap-2 text-body text-action-ink hover:underline">
                    <ShieldCheck aria-hidden className="size-4" />
                    {bt("home.approvalsWaiting", "{n} orders wait for your approval", { n: home.attention.approvalsWaiting })}
                  </Link>
                ) : null}
                {home.attention.cartCount > 0 ? (
                  <PlainButton type="button" onClick={b.openCart} className="flex items-center gap-2 text-start text-body text-action-ink hover:underline">
                    {bt("home.cartItems", "Your cart has {n} items", { n: home.attention.cartCount })}
                  </PlainButton>
                ) : null}
                {home.attention.overdueInvoices > 0 ? (
                  <Link href="/b2b/statement" className="flex items-center gap-2 text-body text-status-danger-ink hover:underline">
                    <TriangleAlert aria-hidden className="size-4" />
                    {bt("home.overdue", "{n} invoice is overdue", { n: home.attention.overdueInvoices })}
                  </Link>
                ) : null}
              </section>
            ) : null}
            <section className="flex flex-col gap-2">
              <h2 className="text-title-3">{bt("home.recent", "Recent orders")}</h2>
              {home.recentOrders.length === 0 ? (
                <EmptyState kind="empty" size="sm" icon={<ClipboardList aria-hidden />} title={bt("orders.empty", "Your orders show here")} />
              ) : (
                <ul className="divide-y divide-border border-y border-border">
                  {home.recentOrders.map((order) => (
                    <li key={order.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                      <Link href={`/b2b/orders/${order.id}`} className="font-mono text-small text-action-ink hover:underline">{order.number}</Link>
                      <span className="text-small text-ink-3">{dayText(order.createdAt, locale)}</span>
                      <StatusMark entry={SALES_ORDER_STATUS[order.status]} look="cell" label={words[order.status]} />
                      <span className="ms-auto tabular-nums">{money(order.total, order.currency)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <p className="text-small text-ink-2">
              {bt("home.yourPrices", "Your prices")}: {home.prices.listNames.length > 0 ? home.prices.listNames.join(", ") : bt("home.standardPrices", "Standard prices")}
            </p>
          </>
        ) : null}
      </div>
    </B2bPage>
  );
}
