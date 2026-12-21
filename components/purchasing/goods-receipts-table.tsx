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
import { BillingStatusBadge, ReceiptReversedBadge, useBillingStatusLabel } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { GoodsReceiptListRow } from "@/lib/purchasing/goods-receipts";
import { useCurrency } from "@/providers/currency-provider";

/** Purchasing → Goods received: every receipt, with how much of it is billed. */
export function GoodsReceiptsTable({
  data,
  pagination,
  branches,
  now,
  canReceive,
}: {
  data: GoodsReceiptListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  canReceive: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const billingLabel = useBillingStatusLabel();

  const list = useListNavigation<GoodsReceiptListRow>({
    items: data,
    pagination,
    tabParam: "billing",
    filterIds: ["date", "location"],
    defaultSortBy: "receivedAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<GoodsReceiptListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("purchasing.receipts.columns.receipt", "Receipt"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <p className="text-xs text-muted-foreground">{row.purchaseOrder ? row.purchaseOrder.number : tSafe("purchasing.receipts.noOrder", "Without an order")}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2 md:hidden">
              {row.status === "reversed" ? <ReceiptReversedBadge /> : <BillingStatusBadge status={row.billingStatus} />}
              <span className="text-xs tabular-nums">{formatPrice(row.totalValue)}</span>
            </div>
          </div>
        ),
        className: "w-[160px]",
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
        id: "units",
        header: tSafe("purchasing.columns.items", "Items"),
        cell: (row) => (
          <span className="text-sm text-muted-foreground">
            {tSafe("purchasing.receipts.unitsSummary", "{units} units on {lines, plural, one {# line} other {# lines}}", { units: formatQuantity(row.units), lines: row.lines })}
          </span>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "value",
        sortable: true,
        header: tSafe("purchasing.columns.value", "Value"),
        cell: (row) => <span className="tabular-nums">{formatPrice(row.totalValue)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "billing",
        header: tSafe("purchasing.columns.billing", "Billing"),
        cell: (row) => (row.status === "reversed" ? <ReceiptReversedBadge look="cell" /> : <BillingStatusBadge status={row.billingStatus} look="cell" />),
        className: "w-[140px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "receivedAt",
        sortable: true,
        header: tSafe("purchasing.fields.receivedAt", "Received on"),
        cell: (row) => <DateCell date={row.receivedAt} format="medium" />,
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatPrice, formatQuantity, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "open", label: tSafe("purchasing.receipts.tabs.toBill", "To bill") },
      { id: "billed", label: billingLabel("billed") },
    ],
    [billingLabel, t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("purchasing.fields.receivedAt", "Received on"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("purchasing.fields.branch", "Branch"),
        type: "select",
        options: [{ label: tSafe("purchasing.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
    ],
    [branches, datePicker, locale, now, tSafe],
  );

  // The file holds every receipt the tab, search, date and branch select — not only this page.
  const exportAction = useListExportAction("/api/purchases/receipts/export");

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("purchasing.receipts.title", "Goods received"),
        addAction: canReceive
          ? { id: "add", label: tSafe("purchasing.receipts.create", "Receive without an order"), icon: <Plus className="h-4 w-4" />, href: "/purchases/receipts/new" }
          : undefined,
        importExportAction: exportAction,
      }),
    [canReceive, exportAction, tSafe],
  );

  const rowActions = (row: GoodsReceiptListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/purchases/receipts/${row.id}`) },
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
      searchPlaceholder={tSafe("purchasing.receipts.search", "Search by receipt, order, supplier or delivery note")}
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
      rowHref={(row) => `/purchases/receipts/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("purchasing.receipts.empty", "No goods received yet")}
    />
  );
}
