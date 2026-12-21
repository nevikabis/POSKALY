"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { dayText, qtyText, query, so } from "./so-api";
import { useSoText } from "./so-text";

interface Group {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  waiting: string;
  orders: number;
  inStock: string;
  incoming: { qty: string; poNumber: string; expectedOn: string | null } | null;
  rows: Array<{ orderId: string; orderNumber: string; orderLineId: string; customerName: string; waiting: string; promisedOn: string | null; ageDays: number; canDeliver: boolean; locationId: string }>;
}

/** CG3 W3-T9 (COM-SO7): what customers are waiting for, by product, oldest promise first; "Deliver" opens the order's delivery sheet. */
export function BackordersView({ canDeliver }: { canDeliver: boolean }) {
  const st = useSoText();
  const locale = useLocale();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [readyOnly, setReadyOnly] = useState(false);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; groups: Group[]; message?: string }>({ status: "loading", groups: [] });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    let live = true;
    setState((current) => ({ ...current, status: "loading" }));
    so<{ groups: Group[] }>(`/api/v1/sales-order-backorders${query({ search: term, readyOnly: readyOnly || undefined })}`)
      .then((data) => live && setState({ status: "ready", groups: data.groups }))
      .catch((error) => live && setState({ status: "error", groups: [], message: describeApiError(error, "") }));
    return () => {
      live = false;
    };
  }, [term, readyOnly, tick]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-xs" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={st("backorders.search", "Search products")} aria-label={st("backorders.search", "Search products")} />
        <Button variant={readyOnly ? "primary" : "secondary"} size="sm" aria-pressed={readyOnly} onClick={() => setReadyOnly((value) => !value)}>
          {st("backorders.readyToDeliver", "Ready to deliver")}
        </Button>
      </div>
      {state.status === "loading" && state.groups.length === 0 ? <Skeleton className="h-40 w-full" /> : null}
      {state.status === "error" ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink">
          <span>{state.message || st("common.loadFailed", "This did not load.")}</span>
          <Button variant="secondary" size="sm" onClick={() => setTick((value) => value + 1)}>
            {st("common.tryAgain", "Try again")}
          </Button>
        </div>
      ) : null}
      {state.status === "ready" && state.groups.length === 0 ? <EmptyState kind="empty" tone="success" icon={<CircleCheck aria-hidden />} title={st("backorders.noneTitle", "No backorders")} description={st("backorders.noneBody", "Every order is delivered or in stock.")} /> : null}
      {state.groups.map((group) => (
        <section key={`${group.productId}|${group.variantId ?? ""}`} className="overflow-hidden rounded-card border border-border bg-card shadow-card" aria-label={group.name}>
          <header className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-border bg-subtle px-4 py-3">
            <div className="min-w-0 flex-1 basis-48">
              <div className="truncate font-medium text-ink">{group.name}</div>
              {group.sku ? <div className="font-mono text-caption text-ink-3">{group.sku}</div> : null}
            </div>
            <div className="text-small tabular-nums text-ink-2">{st("backorders.waiting", "Waiting {qty} · {n} orders", { qty: qtyText(group.waiting), n: group.orders })}</div>
            {Number(group.inStock) > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-caption font-medium text-ink-2">
                <span aria-hidden className="size-2 rounded-full bg-status-success" />
                {st("backorders.inStock", "In stock {n}", { n: qtyText(group.inStock) })}
              </span>
            ) : null}
            {group.incoming ? <div className="text-small text-ink-2">{st("backorders.incoming", "Incoming {qty} · {po} on {date}", { qty: qtyText(group.incoming.qty), po: group.incoming.poNumber, date: group.incoming.expectedOn ? dayText(group.incoming.expectedOn, locale) : "—" })}</div> : null}
          </header>
          <ul className="divide-y divide-border">
            {group.rows.map((row) => {
              const late = row.promisedOn !== null && row.promisedOn < new Date().toISOString().slice(0, 10);
              return (
                <li key={row.orderLineId} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5 ps-8" data-testid="backorder-row">
                  <span className="w-28 font-mono text-small font-medium">{row.orderNumber}</span>
                  <span className="min-w-0 flex-1 basis-40 truncate text-body">{row.customerName}</span>
                  <span className="w-16 text-end text-small tabular-nums">{qtyText(row.waiting)}</span>
                  <span className={`w-20 text-small ${late ? "text-status-danger-ink" : "text-ink-2"}`}>{row.promisedOn ? dayText(row.promisedOn, locale) : ""}</span>
                  <span className="w-20 text-caption text-ink-3">{st("backorders.age", "{n} days", { n: row.ageDays })}</span>
                  {canDeliver && row.canDeliver ? (
                    <Button size="sm" variant="secondary" onClick={() => router.push(`/sales/orders/${row.orderId}?deliver=1`)}>
                      {st("backorders.deliver", "Deliver")}
                    </Button>
                  ) : (
                    <span className="w-16" />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
