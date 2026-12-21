"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Plus } from "@/components/icons/i/plus";
import {
  DataTable,
  DateCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { PurchaseOrderStatusBadge, usePurchaseOrderStatusLabel } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { PurchaseOrderListRow } from "@/lib/purchasing/purchase-orders";
import { useCurrency } from "@/providers/currency-provider";

/** Purchasing → Orders: what the business asked suppliers for, from draft to received. */
export function PurchaseOrdersTable({
  data,
  pagination,
  branches,
  now,
  canCreate,
}: {
  data: PurchaseOrderListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  canCreate: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const statusLabel = usePurchaseOrderStatusLabel();

  const list = useListNavigation<PurchaseOrderListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "createdAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<PurchaseOrderListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("purchasing.orders.columns.order", "Order"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            {row.supplierReference ? <p className="max-w-[12rem] truncate text-xs text-muted-foreground">{row.supplierReference}</p> : null}
            <div className="mt-1 flex flex-wrap items-center gap-2 md:hidden">
              <PurchaseOrderStatusBadge status={row.status} />
              <span className="text-xs tabular-nums">{formatPrice(row.total)}</span>
            </div>
          </div>
        ),
        className: "w-[150px]",
      },
      {
        id: "supplier",
        sortable: true,
        header: tSafe("purchasing.fields.supplier", "Supplier"),
        cell: (row) => (
          <div className="min-w-[10rem]">
            <p className="text-sm font-medium">{row.supplier.name}</p>
            <p className="text-xs text-muted-foreground">{row.location.name}</p>
          </div>
        ),
      },
      {
        id: "received",
        header: tSafe("purchasing.orders.columns.received", "Received"),
        cell: (row) =>
          row.status === "draft" || row.status === "cancelled" ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="text-sm text-muted-foreground">
              {tSafe("purchasing.orders.receivedOf", "{received} of {ordered}", {
                received: formatQuantity(row.receivedUnits),
                ordered: formatQuantity(row.orderedUnits),
              })}
            </span>
          ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "total",
        sortable: true,
        header: tSafe("purchasing.totals.total", "Total"),
        cell: (row) => <span className="tabular-nums">{formatPrice(row.total)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <PurchaseOrderStatusBadge status={row.status} look="cell" />,
        className: "w-[150px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "orderDate",
        sortable: true,
        header: tSafe("purchasing.fields.orderDate", "Order date"),
        cell: (row) => (
          <div className="text-sm">
            <DateCell date={row.orderDate} format="medium" />
            {row.expectedDate ? (
              <p className="text-xs text-muted-foreground">
                {tSafe("purchasing.orders.expected", "Expected")} <DateCell date={row.expectedDate} format="medium" />
              </p>
            ) : null}
          </div>
        ),
        className: "w-[150px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatPrice, formatQuantity, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "draft", label: statusLabel("draft") },
      { id: "open", label: tSafe("purchasing.orders.tabs.open", "Waiting for goods") },
      { id: "received", label: statusLabel("received") },
      { id: "closed", label: statusLabel("closed") },
      { id: "cancelled", label: statusLabel("cancelled") },
    ],
    [statusLabel, t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("purchasing.fields.orderDate", "Order date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("purchasing.fields.branch", "Branch"),
        type: "select",
        options: [{ label: tSafe("purchasing.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
    ],
    [branches, datePicker, locale, now, tSafe],
  );

  // The file holds every order the tab, search, date and branch select — not only this page.
  const exportAction = useListExportAction("/api/purchases/orders/export");

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("purchasing.orders.title", "Purchase orders"),
        addAction: canCreate
          ? { id: "add", label: tSafe("purchasing.orders.create", "New order"), icon: <Plus className="h-4 w-4" />, href: "/purchases/orders/new" }
          : undefined,
        importExportAction: exportAction,
      }),
    [canCreate, exportAction, tSafe],
  );

  const rowActions = (row: PurchaseOrderListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/purchases/orders/${row.id}`) },
  ];

  return (
    <DataTable
      data={list.items}
      columns={columns}
      keyField="id"
      isLoading={list.isLoading}
      loadingMode="rows"
      title={header.title}
      tabs={tabs}
      activeTab={list.activeTab}
      onTabChange={list.handleTabChange}
      actions={header.actions}
      toolbarActions={header.toolbarActions}
      searchable
      searchPlaceholder={tSafe("purchasing.orders.search", "Search by order number, supplier or reference")}
      searchValue={list.search}
      onSearchChange={list.handleSearchChange}
      filters={filters}
      filterValues={list.filters}
      onFilterChange={list.handleFilterChange}
      toolbarLayout={header.toolbarLayout}
      tabsVariant={header.tabsVariant}
      filtersVariant={header.filtersVariant}
      appearance={header.appearance}
      stackedTopControls={header.stackedTopControls}
      showToolbarSortButton={header.showToolbarSortButton}
      sortColumn={list.sortBy}
      sortDirection={list.sortOrder}
      onSortChange={list.handleSortChange}
      pagination={list.pagination}
      onPageChange={list.handlePageChange}
      onPageSizeChange={list.handlePageSizeChange}
      rowHref={(row) => `/purchases/orders/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("purchasing.orders.empty", "No purchase orders found")}
    />
  );
}
