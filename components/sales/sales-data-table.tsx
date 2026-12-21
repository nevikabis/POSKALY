"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Plus } from "@/components/icons/i/plus";
import { DataTable, DateCell, PersonCell, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { PaymentStatusBadge, SaleStatusBadge, useChannelLabel, useTenderLabel } from "@/components/sales/sales-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { BranchOption, CashierOption, CustomerOption, RegisterOption } from "@/lib/sales/sale-screens";
import type { SaleRow } from "@/lib/sales/sale-read";
import { SALE_PAYMENT_STATUSES } from "@/lib/sales/sale-types";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface SalesDataTableProps {
  data: SaleRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: BranchOption[];
  registers: RegisterOption[];
  cashiers: CashierOption[];
  customers: CustomerOption[];
  can: { create: boolean };
  /** The server's clock (ISO), so the date picker's "today" matches the list it filtered. */
  now: string;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
}

/** The URL params that narrow the list; the export sends the same ones. */
const FILTER_IDS = ["date", "location", "channel", "paymentStatus", "kioskOnly", "method", "register", "cashier", "customer", "total"];

/** Sales → All sales: every channel's sales inside the viewer's branches, newest first. */
export function SalesDataTable({ data, pagination, branches, registers, cashiers, customers, can, now, timeZone }: SalesDataTableProps) {
  const t = useTranslations();
  const ts = useTranslations("sales");
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const channelLabel = useChannelLabel();
  const tenderLabel = useTenderLabel();
  const fp = useCurrencyFormatter(data[0]?.currency);

  const list = useListNavigation<SaleRow>({ items: data, pagination, filterIds: FILTER_IDS, defaultSortBy: "soldAt", defaultSortOrder: "desc", defaultPageSize: 20 });

  const columns = useMemo<DataTableColumn<SaleRow>[]>(
    () => [
      {
        id: "number",
        header: ts("columns.number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-small font-medium text-foreground">{row.number}</span>
            {row.localReceiptNumber ? <div className="font-mono text-caption text-ink-3 max-sm:hidden">{row.localReceiptNumber}</div> : null}
          </div>
        ),
        className: "w-[140px]",
        sticky: true,
        phone: "sub",
      },
      { id: "soldAt", header: ts("columns.date"), cell: (row) => <DateCell date={row.soldAt} format="datetime" timeZone={timeZone} />, className: "w-[170px] hidden md:table-cell", headerClassName: "hidden md:table-cell", phone: "sub" },
      {
        id: "customer",
        header: ts("columns.customer"),
        // A named customer has a face; a walk-in has none and reads quieter.
        cell: (row) => (row.customerName ? <PersonCell name={row.customerName} seed={row.customerId ?? undefined} /> : <span className="text-body text-ink-2">{ts("walkIn")}</span>),
        className: "min-w-[160px]",
        phone: "title",
      },
      {
        id: "where",
        header: ts("columns.where"),
        cell: (row) => (
          <div className="text-small">
            <div>{row.locationName}</div>
            <div className="text-caption text-ink-3">{row.channel === "pos" ? `${row.registerName}${row.cashierName ? ` · ${row.cashierName}` : ""}` : channelLabel(row.channel)}</div>
          </div>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      { id: "items", header: ts("columns.items"), cell: (row) => <span className="text-small tabular-nums">{row.lineCount}</span>, className: "w-[80px] text-end hidden xl:table-cell", headerClassName: "text-end hidden xl:table-cell" },
      {
        id: "total",
        header: ts("columns.total"),
        cell: (row) => (
          <div className="text-end tabular-nums">
            <div className="font-semibold">{fp(row.total)}</div>
            {row.due > 0 ? <div className="text-caption text-status-warning-ink">{ts("dueShort", { amount: fp(row.due) })}</div> : null}
          </div>
        ),
        className: "w-[140px] text-end",
        headerClassName: "text-end",
        role: "money",
        phone: "endSub",
      },
      { id: "payment", header: ts("columns.payment"), cell: (row) => <PaymentStatusBadge status={row.paymentStatus} dueKind={row.dueKind} look="cell" />, className: "w-[120px] hidden md:table-cell", headerClassName: "hidden md:table-cell" },
      { id: "status", header: t("common.status"), cell: (row) => <SaleStatusBadge status={row.status} look="cell" />, className: "w-[140px]", role: "status", phone: "end" },
    ],
    [channelLabel, fp, t, timeZone, ts],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "open_due", label: ts("tabs.openDue") },
      { id: "completed", label: ts("status.completed") },
      { id: "partially_returned", label: ts("status.partially_returned") },
      { id: "returned", label: ts("status.returned") },
      { id: "voided", label: ts("status.voided") },
    ],
    [t, ts],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);

  const filters = useMemo<DataTableFilter[]>(() => {
    const all = (label: string) => ({ label, value: "all" });
    const named = (rows: Array<{ _id: string; name: string }>) => rows.map((row) => ({ label: row.name, value: row._id }));
    // A select with nothing to choose from is left out: no registers yet, no sale to a customer yet.
    const select = (id: string, label: string, allLabel: string, rows: Array<{ _id: string; name: string }>): DataTableFilter[] =>
      rows.length ? [{ id, label, type: "select", options: [all(allLabel), ...named(rows)] }] : [];
    return [
      { id: "date", label: tSafe("sales.filters.date", "Date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      { id: "location", label: ts("columns.branch"), type: "select", options: [all(ts("allBranches")), ...named(branches)] },
      {
        id: "channel",
        label: ts("columns.channel"),
        type: "select",
        options: [all(ts("allChannels")), { label: channelLabel("pos"), value: "pos" }, { label: channelLabel("backoffice"), value: "backoffice" }],
      },
      {
        id: "paymentStatus",
        label: tSafe("sales.filters.paymentStatus", "Payment"),
        type: "select",
        options: [all(tSafe("sales.filters.allPayments", "Any payment")), ...SALE_PAYMENT_STATUSES.map((status) => ({ label: ts(`paymentStatus.${status}`), value: status }))],
      },
      {
        id: "kioskOnly",
        label: tSafe("sales.kioskOrders", "Kiosk orders"),
        type: "select",
        options: [all(ts("backToList")), { label: tSafe("sales.kioskOrdersOnly", "Kiosk orders only"), value: "true" }],
      },
      {
        id: "method",
        label: tSafe("sales.filters.method", "Paid with"),
        type: "select",
        options: [all(tSafe("sales.filters.allMethods", "Any method")), ...TENDER_KINDS.map((kind) => ({ label: tenderLabel(kind), value: kind }))],
      },
      ...select("register", tSafe("sales.filters.register", "Register"), tSafe("sales.filters.allRegisters", "All registers"), registers),
      ...select("cashier", tSafe("sales.filters.cashier", "Cashier"), tSafe("sales.filters.allCashiers", "All cashiers"), cashiers),
      ...select("customer", tSafe("sales.filters.customer", "Customer"), tSafe("sales.filters.allCustomers", "All customers"), customers),
      {
        id: "total",
        label: tSafe("sales.filters.total", "Total"),
        type: "range",
        range: { minLabel: tSafe("sales.filters.totalMin", "At least"), maxLabel: tSafe("sales.filters.totalMax", "At most"), applyLabel: tSafe("common.apply", "Apply") },
      },
    ];
  }, [branches, cashiers, channelLabel, customers, datePicker, locale, now, registers, tSafe, tenderLabel, ts]);

  // Every list's Export menu: CSV or PDF of every sale the tab, search and filters select — not only this page.
  const exportAction = useListExportAction("/api/sales/export");

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: ts("title"),
        addAction: can.create ? { id: "new", label: ts("newSale"), icon: <Plus className="h-4 w-4" />, href: "/sales/new", className: "max-sm:w-full" } : undefined,
        importExportAction: exportAction,
      }),
    [can.create, exportAction, ts],
  );

  const rowActions = (row: SaleRow): DataTableAction[] => [{ id: "open", label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/sales/${row.id}`) }];

  return (
    <DataTable
      data={list.items}
      columns={columns}
      keyField="id"
      isLoading={list.isLoading}
      loadingMode="rows"
      title={tableHeader.title}
      tabs={tabs}
      activeTab={list.activeTab}
      onTabChange={list.handleTabChange}
      actions={tableHeader.actions}
      toolbarActions={tableHeader.toolbarActions}
      searchable
      searchPlaceholder={ts("searchPlaceholder")}
      searchValue={list.search}
      onSearchChange={list.handleSearchChange}
      filters={filters}
      filterValues={list.filters}
      onFilterChange={list.handleFilterChange}
      toolbarLayout={tableHeader.toolbarLayout}
      tabsVariant={tableHeader.tabsVariant}
      filtersVariant={tableHeader.filtersVariant}
      appearance={tableHeader.appearance}
      stackedTopControls={tableHeader.stackedTopControls}
      showToolbarSortButton={tableHeader.showToolbarSortButton}
      pagination={list.pagination}
      onPageChange={list.handlePageChange}
      onPageSizeChange={list.handlePageSizeChange}
      onRowClick={(row) => router.push(`/sales/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={ts("empty")}
    />
  );
}
