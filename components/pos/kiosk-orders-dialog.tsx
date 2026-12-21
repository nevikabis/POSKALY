"use client";

import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Search } from "@/components/icons/i/search";
import { Ticket } from "@/components/icons/i/ticket";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { renderKioskTicket } from "@/lib/kiosk/kiosk-ticket";
import { printHtmlInBrowser } from "@/lib/pos/receipt-print";

export interface StaffKioskOrder {
  id: string;
  number: string;
  ticket: string;
  businessDate: string;
  status: string;
  customerName: string | null;
  currency: string;
  estimatedTotal: number;
  placedAt: string;
  expiresAt: string;
  payableUntil: string;
  handoverMode: "at_payment" | "separate";
  branchName: string;
  kioskName: string;
  claimedBy: { id: string; name: string; registerId: string; registerName: string; expiresAt: string } | null;
}

export interface StaffKioskOrderDetail extends StaffKioskOrder {
  lines: Array<{ productId: string; variantId: string | null; name: string; variantLabel: string | null; qty: number; unitPrice: number; lineTotal: number }>;
  saleId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface KioskClaim {
  orderId: string;
  token: string;
  expiresAt: string;
  cartSessionId: string;
}

type ApiSuccess<T> = { success?: boolean; data?: T; message?: string };

function cartSessionId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replaceAll("-", "")
    : `kiosk_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function ticketHtml(ticket: ReturnType<typeof renderKioskTicket>, money: (amount: number, currency: string) => string): string {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(ticket.ticket)}</title><style>body{font-family:system-ui,sans-serif;max-width:360px;margin:20px auto;font-size:13px}.ticket{font-size:36px;font-weight:700;text-align:center}.row{display:flex;justify-content:space-between;gap:12px;margin:6px 0}.total{border-top:1px solid #111;margin-top:12px;padding-top:10px;font-weight:700}@media print{body{margin:0}}</style></head><body><div class="ticket">${escape(ticket.ticket)}</div><p>${escape(ticket.branchName)} · ${escape(ticket.businessDate)}</p><p>${escape(ticket.number)}</p>${ticket.lines.map((line) => `<div class="row"><span>${escape(line.description)} × ${line.qty}</span><span>${escape(money(line.lineTotal, ticket.currency))}</span></div>`).join("")}<div class="row total"><span>${escape(ticket.labels.estimatedTotal)}</span><span>${escape(money(ticket.estimatedTotal, ticket.currency))}</span></div><p>${escape(ticket.footer)}</p></body></html>`;
}

/** Staff-only queue/search/detail/reprint surface. Opening an order creates a server claim first. */
export function POSKioskOrdersDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  registerId: string;
  disabled?: boolean;
  initialSearch?: string | null;
  onOpenOrder: (order: StaffKioskOrderDetail, claim: KioskClaim) => Promise<boolean | void> | boolean | void;
}) {
  const t = useTranslations("pos.kioskOrders");
  const format = useFormatter();
  const [orders, setOrders] = React.useState<StaffKioskOrder[]>([]);
  const [selected, setSelected] = React.useState<StaffKioskOrderDetail | null>(null);
  const [search, setSearch] = React.useState("");
  const [date, setDate] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [opening, setOpening] = React.useState(false);
  const [fulfilling, setFulfilling] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const money = React.useCallback((amount: number, currency: string) => format.number(amount, { style: "currency", currency }), [format]);
  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ registerId: props.registerId });
      if (search.trim()) params.set("search", search.trim());
      if (date) params.set("date", date);
      const response = await fetch(`/api/pos/kiosk-orders?${params.toString()}`, { cache: "no-store" });
      const json = (await response.json().catch(() => null)) as ApiSuccess<{ orders: StaffKioskOrder[] }> | null;
      if (!response.ok || !json?.success) throw new Error(json?.message || t("loadFailed"));
      setOrders(json.data?.orders ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [date, props.registerId, search, t]);

  React.useEffect(() => {
    if (props.open) void load();
  }, [props.open, load]);

  React.useEffect(() => {
    if (props.open && props.initialSearch) setSearch(props.initialSearch);
  }, [props.initialSearch, props.open]);

  const detail = React.useCallback(async (id: string): Promise<StaffKioskOrderDetail | null> => {
    const response = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(id)}?${new URLSearchParams({ registerId: props.registerId }).toString()}`, { cache: "no-store" });
    const json = (await response.json().catch(() => null)) as ApiSuccess<{ order: StaffKioskOrderDetail }> | null;
    if (!response.ok || !json?.success || !json.data?.order) throw new Error(json?.message || t("loadFailed"));
    return json.data.order;
  }, [props.registerId, t]);

  const select = async (id: string) => {
    try {
      setError(null);
      setSelected(await detail(id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("loadFailed"));
    }
  };

  const openOrder = async (takeover = false) => {
    if (!selected || props.disabled || opening) return;
    setOpening(true);
    setError(null);
    const session = cartSessionId();
    try {
      const response = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(selected.id)}/claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registerId: props.registerId, cartSessionId: session, ...(takeover ? { takeover: true, takeoverConfirmed: true } : {}) }),
      });
      const json = (await response.json().catch(() => null)) as ApiSuccess<{ claim: { orderId: string; token: string; expiresAt: string } }> | null;
      if (!response.ok || !json?.success || !json.data?.claim) {
        const taken = (json as { code?: string } | null)?.code === "KIOSK_ORDER_TAKEN";
        if (taken && window.confirm(t("takeoverConfirm"))) return void openOrder(true);
        throw new Error(json?.message || t("claimFailed"));
      }
      const fresh = await detail(selected.id);
      if (!fresh) return;
      const opened = await props.onOpenOrder(fresh, { ...json.data.claim, cartSessionId: session });
      if (opened === false) return;
      props.onOpenChange(false);
      setSelected(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("claimFailed"));
    } finally {
      setOpening(false);
    }
  };

  const reprint = (order: StaffKioskOrderDetail) => {
    const ticket = renderKioskTicket({
      ticket: order.ticket,
      businessDate: order.businessDate,
      branchName: order.branchName,
      number: order.number,
      lines: order.lines,
      estimatedTotal: order.estimatedTotal,
      currency: order.currency,
      labels: { estimatedTotal: t("estimatedTotal"), payAtCounter: t("payAtCounter"), orderNumber: t("orderNumber") },
    });
    if (!printHtmlInBrowser(ticketHtml(ticket, money), `${order.ticket}-${order.businessDate}`)) setError(t("printFailed"));
  };

  const fulfill = async (action: "ready" | "handed-over") => {
    if (!selected || fulfilling) return;
    setFulfilling(true);
    setError(null);
    try {
      const response = await fetch(`/api/pos/kiosk-orders/${encodeURIComponent(selected.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registerId: props.registerId }),
      });
      const json = (await response.json().catch(() => null)) as ApiSuccess<{ order: { status: string } }> | null;
      if (!response.ok || !json?.success) throw new Error(json?.message || t("fulfillmentFailed"));
      const fresh = await detail(selected.id);
      if (fresh) setSelected(fresh);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("fulfillmentFailed"));
    } finally {
      setFulfilling(false);
    }
  };

  if (!props.open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={(event) => event.target === event.currentTarget && props.onOpenChange(false)}>
      <section role="dialog" aria-modal="true" aria-label={t("title")} className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl">
        <header className="flex items-center justify-between border-b px-5 py-4">
          <div><h2 className="text-lg font-semibold">{t("title")}</h2><p className="text-sm text-muted-foreground">{t("description")}</p></div>
          <Button variant="ghost" size="icon" onClick={() => props.onOpenChange(false)} aria-label={t("close")}><X className="h-4 w-4" /></Button>
        </header>
        <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1fr)_minmax(18rem,.8fr)]">
          <div className="min-h-0 border-b p-4 md:border-b-0 md:border-e">
            <div className="mb-3 flex flex-wrap gap-2"><div className="relative min-w-48 flex-1"><Search className="pointer-events-none absolute start-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void load()} className="ps-8" placeholder={t("search")} /></div><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="w-40" /><Button variant="outline" size="icon" onClick={() => void load()} disabled={loading} aria-label={t("refresh")}><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /></Button></div>
            {error ? <p role="alert" className="mb-3 text-sm text-destructive">{error}</p> : null}
            <div className="max-h-[56vh] space-y-2 overflow-y-auto">
              {orders.length === 0 && !loading ? <p className="py-10 text-center text-sm text-muted-foreground">{t("empty")}</p> : null}
              {orders.map((order) => <button key={order.id} type="button" onClick={() => void select(order.id)} className={`w-full rounded-xl border p-3 text-left transition-colors hover:bg-muted/50 ${selected?.id === order.id ? "border-primary bg-primary/5" : "border-border"}`}><div className="flex items-center justify-between gap-3"><span className="font-semibold">{order.ticket}</span><span className="text-xs text-muted-foreground">{order.status}</span></div><p className="mt-1 text-sm">{order.customerName || t("walkIn")}</p><p className="mt-1 text-xs text-muted-foreground">{order.businessDate} · {money(order.estimatedTotal, order.currency)} · {order.kioskName}</p>{order.claimedBy ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{t("claimedBy", { name: order.claimedBy.name, register: order.claimedBy.registerName })}</p> : null}</button>)}
            </div>
          </div>
          <div className="min-h-0 overflow-y-auto p-5">
            {!selected ? <div className="flex h-full min-h-48 flex-col items-center justify-center text-center text-sm text-muted-foreground"><Ticket className="mb-3 h-8 w-8" />{t("selectOrder")}</div> : <div className="space-y-4"><div><div className="flex items-start justify-between gap-3"><div><p className="text-2xl font-bold">{selected.ticket}</p><p className="text-sm text-muted-foreground">{selected.number} · {selected.businessDate}</p></div><span className="rounded-full bg-muted px-2 py-1 text-xs">{selected.status}</span></div><p className="mt-2 text-sm">{selected.customerName || t("walkIn")}</p></div><div className="space-y-2 rounded-xl border p-3">{selected.lines.map((line, index) => <div className="flex justify-between gap-3 text-sm" key={`${line.productId}:${line.variantId ?? ""}:${index}`}><span>{line.name}{line.variantLabel ? ` · ${line.variantLabel}` : ""} × {line.qty}</span><span>{money(line.lineTotal, selected.currency)}</span></div>)}<div className="flex justify-between border-t pt-2 font-semibold"><span>{t("estimatedTotal")}</span><span>{money(selected.estimatedTotal, selected.currency)}</span></div></div>{selected.claimedBy ? <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">{t("claimedBy", { name: selected.claimedBy.name, register: selected.claimedBy.registerName })}</p> : null}<div className="grid gap-2 sm:grid-cols-2"><Button variant="outline" onClick={() => reprint(selected)}><Printer className="h-4 w-4" />{t("reprint")}</Button><Button onClick={() => void openOrder()} disabled={props.disabled || opening || !["placed", "expired"].includes(selected.status)}>{opening ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("openOrder")}</Button>{selected.status === "paid" && selected.handoverMode === "separate" ? <Button variant="secondary" onClick={() => void fulfill("ready")} disabled={fulfilling}>{t("markReady")}</Button> : null}{["paid", "ready"].includes(selected.status) ? <Button variant="secondary" onClick={() => void fulfill("handed-over")} disabled={fulfilling}>{t("handOver")}</Button> : null}</div></div>}
          </div>
        </div>
      </section>
    </div>
  );
}
