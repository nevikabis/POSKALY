"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { PenLine } from "@/components/icons/i/pen-line";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Button } from "@/components/restaurant/ui/button";
import { DataTable, PersonCell, type DataTableAction, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { Tabs, TabsContent } from "@/components/restaurant/ui/tabs";
import { describeApiError } from "@/lib/api/client";
import { BackordersView } from "./backorders-view";
import { dayText, money, num, qtyText, query, so, type DeliveryRow, type OrderRow, type Page } from "./so-api";
import { useSoText } from "./so-text";
import { BackorderChip, DeliveryStatusMark, OrderStatusMark } from "./status";

type Tab = "orders" | "deliveries" | "backorders";
type Counts = { orders: number; deliveries: number; backorders: number };

/**
 * The filter value for "every status". A table filter's own "all" means "no filter", which brings back the list's
 * default view (To deliver), so the choice that shows everything is named differently here and mapped to the API's `all`.
 */
const EVERY = "every";

/**
 * CG3 W3-T9 (COM-SO1, A1): Sales orders · Deliveries · Backorders, one table per view under underline tabs (B11). `can`
 * carries the member's keys (the page guard checked `sales_orders.view`; New needs `sales_orders.manage`, delivery
 * actions `sales_orders.deliver`). A row opens its record with its chevron; the ⋯ is always drawn (B4).
 */
export function OrdersList({ canManage, canDeliver }: { canManage: boolean; canDeliver: boolean }) {
  const st = useSoText();
  const [tab, setTab] = useState<Tab>("orders");
  const [counts, setCounts] = useState<Counts>({ orders: 0, deliveries: 0, backorders: 0 });

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "orders", label: st("tabs.orders", "Orders") },
    { id: "deliveries", label: st("tabs.deliveries", "Deliveries") },
    { id: "backorders", label: st("tabs.backorders", "Backorders") },
  ];

  return (
    <PageShell data-testid="sales-orders-list">
      <PageHeader
        title={st("orders.title", "Sales orders")}
        count={counts.orders || undefined}
        description={st("orders.subtitle", "Orders you deliver now, later or in parts.")}
        primary={
          canManage ? (
            <Button asChild>
              <Link href="/sales/orders/new">
                <Plus aria-hidden className="size-4" />
                {st("orders.new", "New sales order")}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="gap-4">
        <UnderlineTabsList aria-label={st("orders.title", "Sales orders")}>
          {tabs.map((entry) => (
            <UnderlineTabsTrigger key={entry.id} value={entry.id} count={counts[entry.id]}>
              {entry.label}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
        {/* Only the chosen view is mounted, so each reads its own list when it is opened. */}
        <TabsContent value="orders">
          <OrdersTab canManage={canManage} onCounts={setCounts} />
        </TabsContent>
        <TabsContent value="deliveries">
          <DeliveriesTab onCounts={setCounts} />
        </TabsContent>
        <TabsContent value="backorders">
          <BackordersView canDeliver={canDeliver} />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

function useList<T>(path: string) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: T | null; message?: string }>({ status: "loading", data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((current) => ({ ...current, status: "loading" }));
    so<T>(path)
      .then((data) => live && setState({ status: "ready", data }))
      .catch((error) => live && setState({ status: "error", data: null, message: describeApiError(error, "") }));
    return () => {
      live = false;
    };
  }, [path, tick]);
  return { ...state, retry: () => setTick((value) => value + 1) };
}

/** A list that did not load: the message and a retry, drawn where the rows would be. */
function LoadError({ message, onRetry }: { message?: string; onRetry: () => void }) {
  const st = useSoText();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-body text-status-danger-ink">
      <span>{message || st("common.loadFailed", "This did not load.")}</span>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {st("common.tryAgain", "Try again")}
      </Button>
    </div>
  );
}

function OrdersTab({ canManage, onCounts }: { canManage: boolean; onCounts: (counts: Counts) => void }) {
  const router = useRouter();
  const st = useSoText();
  const locale = useLocale();
  const [status, setStatus] = useState("to_deliver");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const path = `/api/v1/sales-orders${query({ status, search: term, limit: 100 })}`;
  const { status: loadState, data, message, retry } = useList<Page<OrderRow> & { counts: Counts }>(path);
  useEffect(() => {
    if (data?.counts) onCounts(data.counts);
  }, [data, onCounts]);

  const filtered = status !== "to_deliver" || term !== "";
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "status",
        label: st("orders.status", "Status"),
        type: "select",
        defaultValue: "to_deliver",
        options: [
          { label: st("orders.toDeliver", "To deliver"), value: "to_deliver" },
          { label: st("orders.all", "All"), value: EVERY },
          { label: st("status.draft", "Draft"), value: "draft" },
          { label: st("status.confirmed", "Confirmed"), value: "confirmed" },
          { label: st("status.partlyDelivered", "Partly delivered"), value: "partly_delivered" },
          { label: st("status.delivered", "Delivered"), value: "delivered" },
          { label: st("status.closed", "Closed"), value: "closed" },
          { label: st("status.cancelled", "Cancelled"), value: "cancelled" },
        ],
      },
    ],
    [st],
  );
  const columns = useMemo<DataTableColumn<OrderRow>[]>(
    () => [
      {
        id: "customer",
        header: st("orders.col.customer", "Customer"),
        cell: (row) => <PersonCell name={row.customerName} seed={row.customerId} subtitleOnPhone={false} subtitle={row.customerPo ? st("orders.po", "PO {po}", { po: row.customerPo }) : undefined} />,
        className: "min-w-[180px]",
        phone: "title",
      },
      {
        id: "number",
        header: st("orders.col.number", "Number"),
        // The moment it was taken stands under the number (it was a column of its own); a phone's facts say the number alone.
        cell: (row) => (
          <div>
            <span className="font-mono text-small font-medium">{row.number}</span>
            <span className="block text-caption text-ink-3 max-sm:hidden">{dayText(row.createdAt, locale)}</span>
          </div>
        ),
        className: "w-[140px]",
        phone: "sub",
      },
      {
        id: "promised",
        header: st("orders.col.promised", "Promised"),
        cell: (row) =>
          row.promisedOn ? (
            <span className={row.daysLate > 0 ? "text-small text-status-danger-ink" : "text-small text-ink-2"}>
              {row.daysLate > 0 ? st("orders.daysLate", "{n} days late", { n: row.daysLate }) : dayText(row.promisedOn, locale)}
            </span>
          ) : null,
        // On a phone the late words keep their room and the number gives way (globals.css, `phone-keep`).
        className: "w-[130px] hidden md:table-cell phone-keep",
        headerClassName: "hidden md:table-cell",
        phone: "sub",
      },
      {
        id: "delivered",
        header: st("orders.col.delivered", "Delivered"),
        cell: (row) => {
          const ordered = num(row.ordered);
          const delivered = num(row.delivered);
          return (
            <div className="flex items-center gap-2">
              <span aria-hidden className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-muted">
                <span className="block h-full bg-status-success" style={{ width: `${ordered > 0 ? Math.min(100, (delivered / ordered) * 100) : 0}%` }} />
              </span>
              <span className="whitespace-nowrap text-caption tabular-nums text-ink-2">{st("orders.ofTotal", "{n} of {total}", { n: qtyText(delivered), total: qtyText(ordered) })}</span>
            </div>
          );
        },
        className: "w-[190px] hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      { id: "total", header: st("orders.col.total", "Total"), cell: (row) => <span className="block text-end tabular-nums">{money(row.total, row.currency, locale)}</span>, className: "w-[130px] text-end", headerClassName: "text-end", role: "money", phone: "endSub" },
      {
        id: "status",
        header: st("orders.col.status", "Status"),
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-2">
            <OrderStatusMark status={row.status} />
            {num(row.backordered) > 0 ? (
              <div className="contents max-sm:hidden">
                <BackorderChip units={qtyText(row.backordered)} />
              </div>
            ) : null}
          </div>
        ),
        className: "w-[200px]",
        role: "status",
        phone: "end",
      },
    ],
    [locale, st],
  );
  const rowActions = (row: OrderRow): DataTableAction[] => [{ id: "open", label: st("common.open", "Open"), href: `/sales/orders/${row.id}` }];
  const clearFilters = () => {
    setStatus("to_deliver");
    setSearch("");
  };

  if (loadState === "error") return <LoadError message={message} onRetry={retry} />;
  return (
    <DataTable
      data={data?.items ?? []}
      columns={columns}
      keyField="id"
      isLoading={loadState === "loading" && !data}
      loadingMode="rows"
      searchable
      searchPlaceholder={st("orders.search", "Search number, customer or PO")}
      searchValue={search}
      searchDebounceMs={0}
      onSearchChange={setSearch}
      filters={filters}
      filterValues={{ status: status === "all" ? EVERY : status }}
      // A cleared filter ("all" or nothing) is the list's own view again.
      onFilterChange={(_id, value) => setStatus(value === EVERY ? "all" : value && value !== "all" ? value : "to_deliver")}
      toolbarLayout="stacked"
      filtersVariant="dropdown"
      appearance="commerce"
      showToolbarSortButton={false}
      onRowClick={(row) => router.push(`/sales/orders/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader=""
      rowActionsVariant="dropdown"
      emptyIcon={<ClipboardList className="size-8 text-ink-3" aria-hidden />}
      emptyMessage={filtered ? st("orders.noneFound", "No orders found") : st("orders.emptyTitle", "Sales orders show here")}
      emptyDescription={filtered ? st("orders.tryClearing", "Try another status or search.") : st("orders.emptyBody", "Take an order now and deliver it later or in parts.")}
      emptyAction={
        filtered ? (
          <Button variant="secondary" onClick={clearFilters}>
            {st("common.clearFilters", "Clear filters")}
          </Button>
        ) : canManage ? (
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href="/sales/orders/new">{st("orders.new", "New sales order")}</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href="/sales/quotations">{st("orders.convertQuotation", "Convert a quotation")}</Link>
            </Button>
          </div>
        ) : undefined
      }
    />
  );
}

function DeliveriesTab({ onCounts }: { onCounts: (counts: Counts) => void }) {
  const router = useRouter();
  const st = useSoText();
  const locale = useLocale();
  const [status, setStatus] = useState("open");
  const { status: loadState, data, message, retry } = useList<Page<DeliveryRow>>(`/api/v1/deliveries${query({ status, limit: 100 })}`);
  const methodWord = useMemo(() => ({ pickup: st("delivery.pickup", "Pickup"), own: st("delivery.own", "Our delivery"), courier: st("delivery.courier", "Courier") }), [st]);
  void onCounts;
  const reload = useCallback(() => retry(), [retry]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "status",
        label: st("orders.status", "Status"),
        type: "select",
        defaultValue: "open",
        options: [
          { label: st("deliveries.open", "Ready and on the way"), value: "open" },
          { label: st("orders.all", "All"), value: EVERY },
          { label: st("status.delivered", "Delivered"), value: "delivered" },
          { label: st("status.cancelled", "Cancelled"), value: "cancelled" },
        ],
      },
    ],
    [st],
  );
  const columns = useMemo<DataTableColumn<DeliveryRow>[]>(
    () => [
      { id: "number", header: st("deliveries.col.number", "Delivery"), cell: (row) => <span className="font-mono text-small font-medium">{row.number}</span>, className: "w-[150px]", phone: "sub" },
      { id: "order", header: st("deliveries.col.order", "Order"), cell: (row) => <span className="font-mono text-small text-ink-2">{row.orderNumber}</span>, className: "w-[150px]" },
      { id: "customer", header: st("orders.col.customer", "Customer"), cell: (row) => <span className="font-medium text-ink">{row.customerName}</span>, className: "min-w-[160px]", phone: "title" },
      { id: "from", header: st("deliveries.col.from", "From"), cell: (row) => <span className="text-small text-ink-2">{row.fromName}</span>, className: "hidden md:table-cell", headerClassName: "hidden md:table-cell" },
      { id: "date", header: st("deliveries.col.date", "Date"), cell: (row) => <span className="text-small text-ink-2">{dayText(row.deliveryOn ?? row.createdAt, locale)}</span>, className: "w-[120px] hidden md:table-cell", headerClassName: "hidden md:table-cell" },
      { id: "method", header: st("deliveries.col.method", "Method"), cell: (row) => <span className="text-small text-ink-2">{methodWord[row.method]}</span>, className: "w-[140px] hidden sm:table-cell", headerClassName: "hidden sm:table-cell", phone: "endSub" },
      {
        id: "status",
        header: st("orders.col.status", "Status"),
        cell: (row) => (
          <div className="flex items-center gap-2">
            <DeliveryStatusMark status={row.status} />
            {row.signed ? <PenLine aria-label={st("deliveries.signed", "Signed")} className="size-4 text-ink-2" /> : null}
          </div>
        ),
        className: "w-[190px]",
        role: "status",
        phone: "end",
      },
    ],
    [locale, methodWord, st],
  );
  const rowActions = (row: DeliveryRow): DataTableAction[] => [{ id: "open", label: st("common.open", "Open"), href: `/sales/orders/deliveries/${row.id}` }];

  if (loadState === "error") return <LoadError message={message} onRetry={reload} />;
  return (
    <DataTable
      data={data?.items ?? []}
      columns={columns}
      keyField="id"
      isLoading={loadState === "loading" && !data}
      loadingMode="rows"
      filters={filters}
      filterValues={{ status: status === "all" ? EVERY : status }}
      onFilterChange={(_id, value) => setStatus(value === EVERY ? "all" : value && value !== "all" ? value : "open")}
      toolbarLayout="stacked"
      filtersVariant="dropdown"
      appearance="commerce"
      showToolbarSortButton={false}
      onRowClick={(row) => router.push(`/sales/orders/deliveries/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader=""
      rowActionsVariant="dropdown"
      emptyIcon={<ClipboardList className="size-8 text-ink-3" aria-hidden />}
      emptyMessage={st("deliveries.emptyTitle", "No deliveries here")}
      emptyDescription={st("deliveries.emptyBody", "Create a delivery from an order to send goods out.")}
    />
  );
}
