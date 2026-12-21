"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Plus } from "@/components/icons/i/plus";
import { StatusBadge } from "@/components/common/status-badge";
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
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { SupplierPaymentListRow } from "@/lib/purchasing/supplier-payments";
import { cn } from "@/lib/utils";
import { useCurrency } from "@/providers/currency-provider";

/** Purchasing → Payments: money paid to suppliers, and what of it is still an advance. */
export function SupplierPaymentsTable({
  data,
  pagination,
  branches,
  now,
  canPay,
}: {
  data: SupplierPaymentListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  canPay: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { formatPrice } = useCurrency();

  const list = useListNavigation<SupplierPaymentListRow>({
    items: data,
    pagination,
    tabParam: "allocation",
    filterIds: ["date", "location"],
    defaultSortBy: "paidAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<SupplierPaymentListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("purchasing.payments.columns.payment", "Payment"),
        cell: (row) => (
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-mono text-sm font-medium", row.status === "reversed" && "text-muted-foreground line-through")}>{row.number}</span>
              {row.status === "reversed" ? (
                <StatusBadge domain="supplierPayment" state="reversed" label={tSafe("purchasing.payments.status.reversed", "Reversed")} />
              ) : null}
            </div>
            <p className="max-w-[12rem] truncate text-xs text-muted-foreground">{[row.method, row.reference].filter(Boolean).join(" · ")}</p>
            <p className="mt-1 text-xs font-medium tabular-nums md:hidden">{formatPrice(row.amount)}</p>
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
        id: "amount",
        sortable: true,
        header: tSafe("purchasing.payments.amount", "Amount"),
        cell: (row) => <span className="tabular-nums">{formatPrice(row.amount)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "advance",
        header: tSafe("purchasing.payments.unallocated", "Advance"),
        cell: (row) =>
          row.unallocatedAmount > 0 ? <span className="tabular-nums text-status-info-ink">{formatPrice(row.unallocatedAmount)}</span> : <span className="text-muted-foreground">—</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "bills",
        header: tSafe("purchasing.payments.columns.bills", "Bills"),
        cell: (row) => <span className="text-sm text-muted-foreground">{row.bills}</span>,
        className: "text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "paidAt",
        sortable: true,
        header: tSafe("purchasing.payments.paidAt", "Paid on"),
        cell: (row) => <DateCell date={row.paidAt} format="medium" />,
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatPrice, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "advance", label: tSafe("purchasing.payments.tabs.advance", "With an advance") },
    ],
    [t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("purchasing.payments.paidAt", "Paid on"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("purchasing.fields.branch", "Branch"),
        type: "select",
        options: [{ label: tSafe("purchasing.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
    ],
    [branches, datePicker, locale, now, tSafe],
  );

  const exportAction = useListExportAction("/api/purchases/payments");
  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("purchasing.payments.title", "Supplier payments"),
        importExportAction: exportAction,
        addAction: canPay
          ? { id: "add", label: tSafe("purchasing.payments.create", "Pay a supplier"), icon: <Plus className="h-4 w-4" />, href: "/purchases/payments/new" }
          : undefined,
      }),
    [exportAction, canPay, tSafe],
  );

  const rowActions = (row: SupplierPaymentListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/purchases/payments/${row.id}`) },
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
      searchPlaceholder={tSafe("purchasing.payments.search", "Search by payment, supplier, reference or bill")}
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
      rowHref={(row) => `/purchases/payments/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("purchasing.payments.empty", "No supplier payments found")}
    />
  );
}
