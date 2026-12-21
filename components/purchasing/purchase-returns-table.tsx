"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { DataTable, DateCell, type DataTableAction, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useReturnReasonLabel } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { PurchaseReturnListRow } from "@/lib/purchasing/purchase-returns";
import { useCurrency } from "@/providers/currency-provider";

/** Purchasing → Returns: goods sent back to suppliers (debit notes). A return starts from its goods receipt. */
export function PurchaseReturnsTable({
  data,
  pagination,
  branches,
  now,
}: {
  data: PurchaseReturnListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const reasonLabel = useReturnReasonLabel();

  const list = useListNavigation<PurchaseReturnListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "returnedAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<PurchaseReturnListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("purchasing.returns.columns.return", "Return"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <p className="font-mono text-xs text-muted-foreground">{row.goodsReceipt.number}</p>
            <p className="mt-1 text-xs tabular-nums md:hidden">{formatPrice(row.totalValue)}</p>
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
            <p className="text-xs text-muted-foreground">
              {row.location.name} · {reasonLabel(row.reason)}
            </p>
          </div>
        ),
      },
      {
        id: "units",
        header: tSafe("purchasing.returns.columns.units", "Units"),
        cell: (row) => <span className="tabular-nums">{formatQuantity(row.units)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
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
        id: "credit",
        header: tSafe("purchasing.returns.columns.credit", "Off what is owed"),
        cell: (row) => (row.payableCredit > 0 ? <span className="tabular-nums">{formatPrice(row.payableCredit)}</span> : <span className="text-muted-foreground">—</span>),
        className: "text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "returnedAt",
        sortable: true,
        header: tSafe("purchasing.returns.returnedAt", "Returned on"),
        cell: (row) => <DateCell date={row.returnedAt} format="medium" />,
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatPrice, formatQuantity, reasonLabel, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("purchasing.returns.returnedAt", "Returned on"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("purchasing.fields.branch", "Branch"),
        type: "select",
        options: [{ label: tSafe("purchasing.filters.allBranches", "All branches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch.id }))],
      },
    ],
    [branches, datePicker, locale, now, tSafe],
  );

  const exportAction = useListExportAction("/api/purchases/returns");
  const header = useMemo(() => buildAdminCommerceTableHeader({ title: tSafe("purchasing.returns.title", "Purchase returns"), importExportAction: exportAction }), [exportAction, tSafe]);

  const rowActions = (row: PurchaseReturnListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/purchases/returns/${row.id}`) },
  ];

  return (
    <DataTable
      data={list.items}
      columns={columns}
      keyField="id"
      isLoading={list.isLoading}
      loadingMode="rows"
      title={header.title}
      actions={header.actions}
      toolbarActions={header.toolbarActions}
      searchable
      searchPlaceholder={tSafe("purchasing.returns.search", "Search by return, supplier or receipt")}
      searchValue={list.search}
      onSearchChange={list.handleSearchChange}
      filters={filters}
      filterValues={list.filters}
      onFilterChange={list.handleFilterChange}
      toolbarLayout={header.toolbarLayout}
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
      rowHref={(row) => `/purchases/returns/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("purchasing.returns.empty", "No purchase returns yet. A return starts from the goods receipt the goods came on.")}
    />
  );
}
