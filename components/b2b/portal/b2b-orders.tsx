"use client";

import { useLocale } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { FileDown } from "@/components/icons/i/file-down";
import Link from "@/components/language/link";
import { StatusMark } from "@/components/patterns/status-mark";
import { StatusTimeline } from "@/components/patterns/status-timeline";
import { PublicStateCard } from "@/components/patterns/public-page";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SALES_ORDER_STATUS } from "@/components/sales-orders/status";
import { DELIVERY_STATUS_WORDS } from "./b2b-delivery-words";
import { dayText, money, num, PUBLIC } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage, useB2b } from "./b2b-provider";
import { orderWords } from "./b2b-order-words";
import type { OrderRowWire } from "./b2b-wire";
import { usePublicGet } from "./use-public-get";

/** CG3 W3-T10 (COM-B9): the company's orders, newest first: number, date, PO, placed by, "6 of 10" delivered, total, status. */
export function B2bOrders() {
  const bt = useB2bText();
  const locale = useLocale();
  const words = orderWords(bt);
  const b = useB2b();
  const list = usePublicGet<{ items: OrderRowWire[] }>(`${PUBLIC}/orders`);
  return (
    <B2bPage title={bt("nav.orders", "Orders")}>
      <div className="flex flex-col gap-4" data-testid="b2b-orders">
        <h1 className="text-title-1">{bt("nav.orders", "Orders")}</h1>
        {list.status === "loading" ? <Skeleton className="h-48 w-full rounded-card" /> : null}
        {list.status === "error" || list.status === "forbidden" ? <PublicStateCard kind="error" actions={<Button variant="secondary" onClick={list.reload}>{bt("common.tryAgain", "Try again")}</Button>} /> : null}
        {list.status === "ready" && list.data.items.length === 0 ? (
          <EmptyState kind="empty" icon={<ClipboardList aria-hidden />} title={bt("orders.empty", "Your orders show here")} primary={b.canOrder ? <Button asChild><Link href="/b2b/catalogue">{bt("home.startOrder", "Start an order")}</Link></Button> : undefined} />
        ) : null}
        {list.status === "ready" && list.data.items.length > 0 ? (
          <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
            <table className="w-full text-body">
              <thead>
                <tr className="border-b border-border text-start text-small text-ink-3">
                  <th className="px-4 py-3 text-start font-medium">{bt("orders.number", "Order")}</th>
                  <th className="px-4 py-3 text-start font-medium">{bt("orders.date", "Date")}</th>
                  <th className="px-4 py-3 text-start font-medium">{bt("orders.po", "PO")}</th>
                  <th className="px-4 py-3 text-start font-medium">{bt("orders.placedBy", "Placed by")}</th>
                  <th className="px-4 py-3 text-end font-medium">{bt("orders.delivered", "Delivered")}</th>
                  <th className="px-4 py-3 text-end font-medium">{bt("orders.total", "Total")}</th>
                  <th className="px-4 py-3 text-start font-medium">{bt("orders.status", "Status")}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((order) => (
                  <tr key={order.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3"><Link href={`/b2b/orders/${order.id}`} className="font-mono text-small text-action-ink hover:underline">{order.number}</Link></td>
                    <td className="px-4 py-3">{dayText(order.createdAt, locale)}</td>
                    <td className="px-4 py-3">{order.customerPo ?? ""}</td>
                    <td className="px-4 py-3">{order.placedBy ?? ""}</td>
                    <td className="px-4 py-3 text-end tabular-nums">{bt("orders.deliveredOf", "{done} of {all}", { done: num(order.delivered), all: num(order.ordered) })}</td>
                    <td className="px-4 py-3 text-end tabular-nums">{money(order.total, order.currency)}</td>
                    <td className="px-4 py-3"><StatusMark entry={SALES_ORDER_STATUS[order.status]} look="cell" label={words[order.status]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </B2bPage>
  );
}

interface OrderDetailWire extends OrderRowWire {
  deliveryAddress: string | null;
  promisedOn: string | null;
  steps: Array<{ id: string; state: "done" | "current" | "later" }>;
  lines: Array<{ name: string; sku: string | null; ordered: number; delivered: number; stillToCome: number; unitPrice: number }>;
  deliveries: Array<{ id: string; number: string; status: "ready" | "on_the_way" | "delivered" | "cancelled"; deliveredAt: string | null; deliveryOn: string | null; signed: boolean }>;
  invoices: Array<{ id: string; number: string; total: number; due: number; status: string }>;
  again: Array<{ productId: string; variantId: string | null; qty: number; sku: string | null; name: string }>;
}

/** CG3 W3-T10 (COM-B9): one order: the tracker (K14 steps), its lines, deliveries and invoices; "Order again" fills the cart. */
export function B2bOrderDetail({ id }: { id: string }) {
  const bt = useB2bText();
  const locale = useLocale();
  const b = useB2b();
  const words = orderWords(bt);
  const data = usePublicGet<OrderDetailWire>(`${PUBLIC}/orders/${id}`);
  const stepWord = (key: string) => bt(`orderSteps.${key}`, { placed: "Placed", approved: "Approved", confirmed: "Confirmed", delivered: "Delivered", invoiced: "Invoiced" }[key] ?? key);
  return (
    <B2bPage title={bt("nav.orders", "Orders")} width="regular">
      {data.status === "loading" ? <Skeleton className="h-64 w-full rounded-card" /> : null}
      {data.status === "error" || data.status === "forbidden" ? <PublicStateCard kind={data.status === "error" && data.code === "NOT_FOUND" ? "not_found" : "error"} /> : null}
      {data.status === "ready" ? (
        <div className="flex flex-col gap-6" data-testid="b2b-order-detail">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-title-1">{bt("orders.orderNumber", "Order {number}", { number: data.data.number })}</h1>
              <StatusMark entry={SALES_ORDER_STATUS[data.data.status]} look="pill" label={words[data.data.status]} />
            </div>
            {b.canOrder ? (
              <Button
                onClick={async () => {
                  if (await b.addItems(data.data.again.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty })))) b.openCart();
                }}
              >
                {bt("orders.again", "Order again")}
              </Button>
            ) : null}
          </header>
          <StatusTimeline variant="steps" steps={data.data.steps.map((step) => ({ id: step.id, label: step.id === "delivered" && step.state !== "done" && data.data.delivered > 0 ? `${stepWord(step.id)} · ${bt("orders.deliveredOf", "{done} of {all}", { done: num(data.data.delivered), all: num(data.data.ordered) })}` : stepWord(step.id), state: step.state }))} />
          <section className="rounded-card border border-border bg-card p-5 shadow-card">
            <h2 className="mb-3 text-title-3">{bt("orders.lines", "Lines")}</h2>
            <table className="w-full text-body">
              <thead>
                <tr className="border-b border-border text-small text-ink-3">
                  <th className="py-2 text-start font-medium">{bt("orders.item", "Item")}</th>
                  <th className="py-2 text-end font-medium">{bt("orders.ordered", "Ordered")}</th>
                  <th className="py-2 text-end font-medium">{bt("orders.delivered", "Delivered")}</th>
                  <th className="py-2 text-end font-medium">{bt("orders.stillToCome", "Still to come")}</th>
                </tr>
              </thead>
              <tbody>
                {data.data.lines.map((line, index) => (
                  <tr key={index} className="border-b border-border last:border-0">
                    <td className="py-2">{line.name}{line.sku ? <span className="ms-2 font-mono text-caption text-ink-3">{line.sku}</span> : null}</td>
                    <td className="py-2 text-end tabular-nums">{num(line.ordered)}</td>
                    <td className="py-2 text-end tabular-nums">{num(line.delivered)}</td>
                    <td className="py-2 text-end tabular-nums">{num(line.stillToCome)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-end text-body font-medium tabular-nums">{money(data.data.total, data.data.currency)}</p>
          </section>
          {data.data.deliveries.length > 0 ? (
            <section className="rounded-card border border-border bg-card p-5 shadow-card">
              <h2 className="mb-3 text-title-3">{bt("orders.deliveries", "Deliveries")}</h2>
              <ul className="divide-y divide-border">
                {data.data.deliveries.map((delivery) => (
                  <li key={delivery.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="font-mono text-small">{delivery.number}</span>
                    <span className="text-small text-ink-3">{dayText(delivery.deliveredAt ?? delivery.deliveryOn, locale)}</span>
                    <span className="inline-flex items-center gap-1 text-small">{delivery.status === "delivered" ? <Check aria-hidden className="size-4 text-status-success-ink" /> : null}{DELIVERY_STATUS_WORDS(bt)[delivery.status]}</span>
                    {delivery.signed ? <span className="text-caption text-ink-3">{bt("orders.signed", "Signed")}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {data.data.invoices.length > 0 ? (
            <section className="rounded-card border border-border bg-card p-5 shadow-card">
              <h2 className="mb-3 text-title-3">{bt("orders.invoices", "Invoices")}</h2>
              <ul className="divide-y divide-border">
                {data.data.invoices.map((invoice) => (
                  <li key={invoice.id} className="flex flex-wrap items-center gap-3 py-2">
                    <span className="font-mono text-small">{invoice.number}</span>
                    <span className="tabular-nums">{money(invoice.total, data.data.currency)}</span>
                    <span className="text-small text-ink-2">{invoice.due > 0 ? bt("orders.dueAmount", "{amount} due", { amount: money(invoice.due, data.data.currency) }) : bt("orders.paid", "Paid")}</span>
                    {invoice.due > 0 && b.canOrder ? <Button asChild size="sm" variant="secondary" className="ms-auto"><Link href="/b2b/statement">{bt("orders.pay", "Pay")}</Link></Button> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <p className="flex items-center gap-1.5 text-caption text-ink-3"><FileDown aria-hidden className="size-3.5" />{bt("orders.pdfLater", "Delivery notes and invoices as PDF: ask {shop}.", { shop: b.storeName })}</p>
        </div>
      ) : null}
    </B2bPage>
  );
}
