"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { Clock } from "@/components/icons/i/clock";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Printer } from "@/components/icons/i/printer";
import Link from "@/components/language/link";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { IconTile } from "@/components/common/icon-tile";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Button, PlainButton } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { DeliverySheet } from "./delivery-sheet";
import { dayText, money, num, qtyText, so, type OrderDetail } from "./so-api";
import { useSoText } from "./so-text";
import { DeliveryStatusMark, OrderStatusMark } from "./status";
import { PlannedChargesCard } from "@/components/hardware/charges-page"; // posify-cloud (BT Lane H Hardware, D-776)

type Tab = "lines" | "deliveries" | "invoices" | "history";
type Pending = null | { action: "close" | "cancel" | "release" | "confirm" };

/**
 * CG3 W3-T9 (COM-SO3, A2): one order's state (reserved, delivered, back-ordered, invoiced) and its next step. The Primary
 * follows the state: Confirm order (draft), Create delivery, Create invoice. `?deliver=1` opens the delivery sheet (the
 * back-orders view sends people there).
 */
export function OrderDetailView({ id, permissions, autoDeliver }: { id: string; permissions: readonly string[]; autoDeliver: boolean }) {
  const st = useSoText();
  const locale = useLocale();
  const router = useRouter();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "missing">("loading");
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<Tab>("lines");
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [opened, setOpened] = useState(false);

  const can = (key: string) => permissions.includes(key);
  const load = useCallback(async () => {
    try {
      setOrder(await so<OrderDetail>(`/api/v1/sales-orders/${id}`));
      setState("ready");
    } catch (failure) {
      const status = (failure as { status?: number }).status;
      setMessage(describeApiError(failure, ""));
      setState(status === 404 ? "missing" : "error");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (autoDeliver && order && !opened && order.actions.includes("createDelivery") && can("sales_orders.deliver")) {
      setSheet(true);
      setOpened(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDeliver, order, opened]);

  const run = async (path: string, done: string, body: unknown = {}) => {
    setBusy(true);
    try {
      await so(path, { method: "POST", body });
      toast.success(done);
      setPending(null);
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, st("detail.actionFailed", "That did not work.")));
    } finally {
      setBusy(false);
    }
  };

  const history = useMemo<StatusTimelineEntry[]>(() => {
    if (!order) return [];
    const words: Record<string, string> = {
      created: st("history.created", "Order created"),
      edited: st("history.edited", "Order edited"),
      confirmed: st("history.confirmed", "Order confirmed"),
      closed: st("history.closed", "Order closed"),
      cancelled: st("history.cancelled", "Order cancelled"),
      delivery_created: st("history.deliveryCreated", "Delivery created"),
      delivery_dispatched: st("history.deliveryDispatched", "Delivery on the way"),
      delivery_handed_over: st("history.deliveryHandedOver", "Delivery handed over"),
      reservations_released: st("history.released", "Reservations released"),
      invoiced: st("history.invoiced", "Invoiced"),
    };
    return [...order.history].reverse().map((entry, index) => {
      const detail = [typeof entry.delivery === "string" ? entry.delivery : null, typeof entry.sale === "string" ? entry.sale : null, typeof entry.fromQuotation === "string" ? entry.fromQuotation : null].filter(Boolean).join(" · ");
      return {
        id: `${entry.at}-${index}`,
        at: entry.at,
        atDisplay: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.at)),
        kind: "event" as const,
        text: `${words[entry.type] ?? entry.type}${detail ? ` · ${detail}` : ""}`,
      };
    });
  }, [order, st, locale]);

  if (state === "loading") return <PageShell width="record" aria-busy="true"><Skeleton className="h-16 w-full" /><Skeleton className="h-24 w-full" /></PageShell>;
  if (state === "missing" || state === "error" || !order) {
    return (
      <div className="mx-auto w-full max-w-[720px] py-12 text-center">
        <p className="text-title-3 text-ink">{state === "missing" ? st("detail.notFound", "This order was not found") : message || st("common.loadFailed", "This did not load.")}</p>
        {state === "error" ? <Button className="mt-4" variant="secondary" onClick={() => { setState("loading"); void load(); }}>{st("common.tryAgain", "Try again")}</Button> : null}
      </div>
    );
  }

  const has = (action: string) => order.actions.includes(action);
  const manage = can("sales_orders.manage");
  const deliver = can("sales_orders.deliver");
  const waiting = num(order.figures.backordered);
  const primary = has("confirm") && manage ? (
    <Button onClick={() => setPending({ action: "confirm" })}>{st("detail.confirmOrder", "Confirm order")}</Button>
  ) : has("createDelivery") && deliver ? (
    <Button onClick={() => setSheet(true)}>{st("detail.createDelivery", "Create delivery")}</Button>
  ) : has("createInvoice") && manage && can("sales.create") ? (
    <Button loading={busy} onClick={() => void run(`/api/v1/sales-orders/${order.id}/invoice`, st("detail.invoiceMade", "Invoice created"))}>{st("detail.createInvoice", "Create invoice")}</Button>
  ) : undefined;

  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="icon" aria-label={st("detail.more", "More actions")}>
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {has("edit") && manage ? <DropdownMenuItem onSelect={() => router.push(`/sales/orders/${order.id}/edit`)}>{st("detail.edit", "Edit")}</DropdownMenuItem> : null}
        {has("releaseReservations") && manage ? <DropdownMenuItem onSelect={() => setPending({ action: "release" })}>{st("detail.release", "Release reservations")}</DropdownMenuItem> : null}
        {has("close") && manage ? <DropdownMenuItem onSelect={() => setPending({ action: "close" })}>{st("detail.close", "Close order")}</DropdownMenuItem> : null}
        {has("cancel") && manage ? <DropdownMenuItem onSelect={() => setPending({ action: "cancel" })}>{st("detail.cancel", "Cancel order")}</DropdownMenuItem> : null}
        {manage ? <DropdownMenuItem onSelect={() => void so<{ id: string }>(`/api/v1/sales-orders/${order.id}/duplicate`, { method: "POST", body: {} }).then((made) => router.push(`/sales/orders/${made.id}/edit`)).catch((failure) => toast.error(describeApiError(failure, "")))}>{st("detail.duplicate", "Duplicate")}</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const meta = [order.customerName, order.customerPo ? st("orders.po", "PO {po}", { po: order.customerPo }) : null, order.promisedOn ? st("detail.promised", "promised {date}", { date: dayText(order.promisedOn, locale) }) : null, order.accountRepName ? st("detail.rep", "rep {name}", { name: order.accountRepName }) : null].filter(Boolean).join(" · ");
  const confirmCopy: Record<NonNullable<Pending>["action"], { title: string; body: string; yes: string; path: string; done: string }> = {
    confirm: { title: st("detail.confirmTitle", "Confirm {number}?", { number: order.number }), body: st("detail.confirmBody", "Stock is held for this order where the branch has it. The rest is back-ordered."), yes: st("detail.confirmOrder", "Confirm order"), path: "confirm", done: st("form.confirmed", "Order confirmed") },
    close: { title: st("detail.closeTitle", "Close {number}?", { number: order.number }), body: st("detail.closeBody", "{n} back-ordered units will not be delivered.", { n: qtyText(Math.max(0, num(order.figures.ordered) - num(order.figures.delivered))) }), yes: st("detail.close", "Close order"), path: "close", done: st("detail.closed", "Order closed") },
    cancel: { title: st("detail.cancelTitle", "Cancel {number}?", { number: order.number }), body: st("detail.cancelBody", "Reservations are released. Nothing has been delivered."), yes: st("detail.cancel", "Cancel order"), path: "cancel", done: st("detail.cancelled", "Order cancelled") },
    release: { title: st("detail.releaseTitle", "Release the reservations of {number}?", { number: order.number }), body: st("detail.releaseBody", "The held units are free for other orders. This order stops holding stock."), yes: st("detail.release", "Release reservations"), path: "release", done: st("detail.released", "Reservations released") },
  };
  const active = pending ? confirmCopy[pending.action] : null;

  return (
    <PageShell width="record" data-testid="sales-order-detail">
      <RecordHeader
        title={<span className="font-mono">{order.number}</span>}
        thumb={<IconTile icon={<Clock aria-hidden />} size="lg" />}
        status={<OrderStatusMark status={order.status} look="pill" />}
        meta={meta}
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer aria-hidden className="size-4" />
            {st("detail.print", "Print")}
          </Button>
        }
        more={more}
        primary={primary}
      >
        <StatStrip className="mt-4">
          <StatStripCell label={st("detail.total", "Total")} value={money(order.total, order.currency, locale)} strong />
          <StatStripCell label={st("detail.delivered", "Delivered")} value={st("detail.unitsOf", "{n} of {total} units", { n: qtyText(order.figures.delivered), total: qtyText(order.figures.ordered) })} />
          <StatStripCell label={st("detail.invoiced", "Invoiced")} value={money(order.figures.invoicedAmount, order.currency, locale)} />
          <StatStripCell label={st("detail.balanceDue", "Balance due")} value={money(order.figures.balanceDue, order.currency, locale)} />
        </StatStrip>
      </RecordHeader>

      {waiting > 0 ? (
        <p role="status" className="rounded-card border border-status-info-line bg-status-info-soft px-4 py-3 text-body text-status-info-ink">
          {st("detail.waitingForStock", "Waiting for stock: {n} units back-ordered", { n: qtyText(waiting) })}
          {order.waiting?.expected ? ` · ${st("detail.expected", "Expected {date} on {po}", { date: order.waiting.expected.expectedOn ? dayText(order.waiting.expected.expectedOn, locale) : "—", po: order.waiting.expected.poNumber })}` : ""}
        </p>
      ) : null}

      {/* posify-cloud (BT Lane H Hardware, D-776): the order's planned transport, loading and cutting charges (Settings → Inventory "Invoice charges"). */}
      <PlannedChargesCard docKind="sales_order" docId={id} canEdit={can("sales_orders.manage")} />

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-border">
        {(
          [
            ["lines", st("detail.tabLines", "Lines")],
            ["deliveries", `${st("detail.tabDeliveries", "Deliveries")} (${order.deliveries.length})`],
            ["invoices", `${st("detail.tabInvoices", "Invoices")} (${order.invoices.length})`],
            ["history", st("detail.tabHistory", "History")],
          ] as Array<[Tab, string]>
        ).map(([key, label]) => (
          <PlainButton key={key} role="tab" type="button" aria-selected={tab === key} onClick={() => setTab(key)} className={`-mb-px border-b-2 px-3 py-2 text-body font-medium ${tab === key ? "border-action text-action-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
            {label}
          </PlainButton>
        ))}
      </div>

      {tab === "lines" ? (
        <div data-phone-lines="" className="overflow-x-auto rounded-card border border-border bg-card shadow-card [--lines-inset:1rem]">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{st("detail.colProduct", "Product")}</TableHead>
                <TableHead className="text-end">{st("detail.colOrdered", "Ordered")}</TableHead>
                <TableHead className="text-end">{st("detail.colReserved", "Reserved")}</TableHead>
                <TableHead className="text-end">{st("detail.colDelivered", "Delivered")}</TableHead>
                <TableHead className="text-end">{st("detail.colBackordered", "Back-ordered")}</TableHead>
                <TableHead className="text-end">{st("detail.colPrice", "Unit price")}</TableHead>
                <TableHead className="text-end">{st("detail.colTotal", "Line total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.lines.map((line) => (
                <TableRow key={line.id} className="h-11">
                  <TableCell data-line="title">
                    <div className="font-medium">{line.name}</div>
                    {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums" data-line="fact">{qtyText(line.ordered)}</TableCell>
                  <TableCell className="text-end tabular-nums">{qtyText(line.reserved)}</TableCell>
                  <TableCell className="text-end tabular-nums" data-line={num(line.delivered) > 0 ? "note" : undefined} data-label={st("detail.colDelivered", "Delivered")}>{qtyText(line.delivered)}</TableCell>
                  <TableCell className={`text-end tabular-nums ${num(line.backordered) > 0 ? "text-status-warning-ink" : ""}`} data-line={num(line.backordered) > 0 ? "note" : undefined} data-label={st("detail.colBackordered", "Back-ordered")}>
                    {num(line.backordered) > 0 ? <span className="inline-flex items-center gap-1"><Clock aria-hidden className="size-3.5" />{qtyText(line.backordered)}</span> : qtyText(line.backordered)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums" data-line="fact" data-label="×">{money(line.unitPrice, order.currency, locale)}</TableCell>
                  <TableCell className="text-end font-semibold tabular-nums" data-line="end">{money(line.lineTotal, order.currency, locale)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-subtle font-medium">
                <TableCell data-line="title">{st("detail.totals", "Totals")}</TableCell>
                <TableCell className="text-end tabular-nums">{qtyText(order.figures.ordered)}</TableCell>
                <TableCell />
                <TableCell className="text-end tabular-nums">{qtyText(order.figures.delivered)}</TableCell>
                <TableCell className="text-end tabular-nums">{qtyText(order.figures.backordered)}</TableCell>
                <TableCell />
                <TableCell className="text-end tabular-nums" data-line="end">{money(order.total, order.currency, locale)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      ) : null}

      {tab === "deliveries" ? (
        order.deliveries.length === 0 ? (
          <p className="rounded-card border border-border bg-card p-6 text-body text-ink-2">{st("detail.noDeliveries", "No deliveries yet.")}</p>
        ) : (
          <div data-phone-lines="" className="overflow-x-auto rounded-card border border-border bg-card shadow-card [--lines-inset:1rem]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{st("deliveries.col.number", "Delivery")}</TableHead>
                  <TableHead>{st("deliveries.col.date", "Date")}</TableHead>
                  <TableHead>{st("deliveries.col.from", "From")}</TableHead>
                  <TableHead className="text-end">{st("detail.units", "Units")}</TableHead>
                  <TableHead>{st("orders.col.status", "Status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {order.deliveries.map((delivery) => (
                  <TableRow key={delivery.id} className="h-11 cursor-pointer" onClick={() => router.push(`/sales/orders/deliveries/${delivery.id}`)}>
                    <TableCell className="font-mono text-small font-medium" data-line="title">
                      <Link href={`/sales/orders/deliveries/${delivery.id}`} onClick={(event) => event.stopPropagation()} className="hover:underline">
                        {delivery.number}
                      </Link>
                    </TableCell>
                    <TableCell className="text-small text-ink-2" data-line="fact">{dayText(delivery.deliveryOn ?? delivery.createdAt, locale)}</TableCell>
                    <TableCell className="text-small text-ink-2" data-line="fact">{delivery.fromName}</TableCell>
                    <TableCell className="text-end tabular-nums" data-line="fact" data-label={st("detail.units", "Units")}>{qtyText(delivery.units)}</TableCell>
                    <TableCell data-line="end">
                      <DeliveryStatusMark status={delivery.status} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : null}

      {tab === "invoices" ? (
        order.invoices.length === 0 ? (
          <p className="rounded-card border border-border bg-card p-6 text-body text-ink-2">{st("detail.noInvoices", "Nothing invoiced yet.")}</p>
        ) : (
          <div data-phone-lines="" className="overflow-x-auto rounded-card border border-border bg-card shadow-card [--lines-inset:1rem]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{st("detail.invNumber", "Invoice")}</TableHead>
                  <TableHead>{st("deliveries.col.date", "Date")}</TableHead>
                  <TableHead className="text-end">{st("detail.invAmount", "Amount")}</TableHead>
                  <TableHead className="text-end">{st("detail.invDue", "Due")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {order.invoices.map((invoice) => (
                  <TableRow key={invoice.saleId} className="h-11">
                    <TableCell className="font-mono text-small font-medium" data-line="title">
                      <Link href={`/sales/${invoice.saleId}`} className="hover:underline">
                        {invoice.number}
                      </Link>
                    </TableCell>
                    <TableCell className="text-small text-ink-2" data-line="fact">{dayText(invoice.soldAt, locale)}</TableCell>
                    <TableCell className="text-end font-semibold tabular-nums" data-line="end">{money(invoice.total, order.currency, locale)}</TableCell>
                    <TableCell className="text-end tabular-nums" data-line={num(invoice.due) > 0 ? "fact" : undefined} data-label={st("detail.invDue", "Due")}>{money(invoice.due, order.currency, locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      ) : null}

      {tab === "history" ? <StatusTimeline variant="list" entries={history} title={st("detail.tabHistory", "History")} /> : null}

      <DeliverySheet orderId={order.id} orderNumber={order.number} open={sheet} onOpenChange={setSheet} mayOversell={can("inventory.sell_negative")} onCreated={() => { setTab("deliveries"); void load(); }} />

      <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{active?.title}</DialogTitle>
            <DialogDescription>{active?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="quiet" onClick={() => setPending(null)}>
              {st("common.cancel", "Cancel")}
            </Button>
            <Button variant={pending?.action === "cancel" || pending?.action === "close" ? "destructive" : "primary"} loading={busy} onClick={() => pending && active && void run(`/api/v1/sales-orders/${order.id}/${active.path}`, active.done, pending.action === "release" ? {} : { version: order.version })}>
              {active?.yes}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
