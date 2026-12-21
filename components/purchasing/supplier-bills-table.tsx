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
import { BillStatusBadge, useBillStatusLabel } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import { useCurrency } from "@/providers/currency-provider";

/** Purchasing → Bills: what suppliers asked to be paid for, and what is left to pay. */
export function SupplierBillsTable({
  data,
  pagination,
  branches,
  now,
  canBill,
}: {
  data: SupplierBillListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  canBill: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const statusLabel = useBillStatusLabel();

  const list = useListNavigation<SupplierBillListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "billDate",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<SupplierBillListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("purchasing.bills.columns.bill", "Bill"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <p className="max-w-[12rem] truncate text-xs text-muted-foreground">
              {row.supplierReference ?? (row.kind === "direct" ? tSafe("purchasing.bills.direct", "Direct bill") : "")}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2 md:hidden">
              <BillStatusBadge status={row.status} overdue={row.overdue} />
              {row.dueAmount > 0 ? <span className="text-xs font-medium tabular-nums">{formatPrice(row.dueAmount)}</span> : null}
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
        id: "total",
        sortable: true,
        header: tSafe("purchasing.totals.total", "Total"),
        cell: (row) => <span className="tabular-nums">{formatPrice(row.total)}</span>,
        className: "text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "due",
        sortable: true,
        header: tSafe("purchasing.bills.columns.due", "Left to pay"),
        cell: (row) => <span className={`tabular-nums ${row.dueAmount > 0 ? "font-medium" : "text-muted-foreground"}`}>{formatPrice(row.dueAmount)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <BillStatusBadge status={row.status} overdue={row.overdue} look="cell" />,
        className: "w-[130px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "dueDate",
        sortable: true,
        header: tSafe("purchasing.fields.dueDate", "Due date"),
        cell: (row) => (
          <span className={row.overdue ? "text-status-danger-ink" : undefined}>
            <DateCell date={row.dueDate} format="medium" />
          </span>
        ),
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatPrice, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "open", label: tSafe("purchasing.bills.tabs.open", "To pay") },
      { id: "overdue", label: statusLabel("overdue") },
      { id: "paid", label: statusLabel("paid") },
      { id: "void", label: statusLabel("void") },
    ],
    [statusLabel, t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("purchasing.fields.billDate", "Bill date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("purchasing.fields.branch", "Branch"),
        type: "select",
        options: [{ label: tSafe("purchasing.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
    ],
    [branches, datePicker, locale, now, tSafe],
  );

  const exportAction = useListExportAction("/api/purchases/bills");
  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("purchasing.bills.title", "Supplier bills"),
        importExportAction: exportAction,
        addAction: canBill
          ? { id: "add", label: tSafe("purchasing.bills.create", "Record a bill"), icon: <Plus className="h-4 w-4" />, href: "/purchases/bills/new" }
          : undefined,
      }),
    [exportAction, canBill, tSafe],
  );

  const rowActions = (row: SupplierBillListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/purchases/bills/${row.id}`) },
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
      searchPlaceholder={tSafe("purchasing.bills.search", "Search by bill, supplier or their invoice number")}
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
      rowHref={(row) => `/purchases/bills/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("purchasing.bills.empty", "No supplier bills found")}
    />
  );
}
