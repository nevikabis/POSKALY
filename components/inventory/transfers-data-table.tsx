"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Inbox } from "@/components/icons/i/inbox";
import { ArrowRight } from "@/components/icons/i/arrow-right";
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
import { TransferStatusBadge, useFormatQuantity, useTransferStatusLabel } from "@/components/inventory/inventory-ui";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { TRANSFER_STATUSES } from "@/lib/inventory/transfer-rules";
import type { TransferListRow } from "@/lib/inventory/transfers";

interface TransfersDataTableProps {
  data: TransferListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  locations: Array<{ _id: string; name: string }>;
  can: { transfer: boolean };
}

/** Inventory → Transfers: stock moving between branches, from draft to received. */
export function TransfersDataTable({ data, pagination, now, locations, can }: TransfersDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const statusLabel = useTransferStatusLabel();

  const list = useListNavigation<TransferListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "createdAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<TransferListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("inventory.transfers.columns.transfer", "Transfer"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            {row.reference ? <p className="max-w-[12rem] truncate text-xs text-muted-foreground">{row.reference}</p> : null}
            <div className="mt-1 md:hidden">
              <TransferStatusBadge status={row.status} />
            </div>
          </div>
        ),
        className: "w-[170px]",
      },
      {
        id: "route",
        header: tSafe("inventory.transfers.columns.route", "From → To"),
        cell: (row) => (
          <span className="inline-flex flex-wrap items-center gap-1 text-sm">
            {row.from.name}
            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            {row.to.name}
          </span>
        ),
      },
      {
        id: "items",
        header: tSafe("inventory.transfers.columns.items", "Items"),
        cell: (row) => (
          <span className="text-sm">
            {tSafe("inventory.transfers.itemsSummary", "{units} units across {lines} lines", {
              units: formatQuantity(row.totalUnits),
              lines: row.lines,
            })}
          </span>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "progress",
        header: tSafe("inventory.transfers.columns.progress", "Received"),
        cell: (row) =>
          row.status === "in_transit" || row.status === "completed" ? (
            <span className="text-sm text-muted-foreground">
              {tSafe("inventory.transfers.receiptProgress", "{done} of {units} received", {
                done: formatQuantity(row.settledUnits),
                units: formatQuantity(row.totalUnits),
              })}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        className: "hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <TransferStatusBadge status={row.status} />,
        className: "w-[150px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        role: "status",
      },
      {
        id: "updatedAt",
        sortable: true,
        header: tSafe("inventory.transfers.columns.updated", "Updated"),
        cell: (row) => <DateCell date={row.updatedAt} format="medium" />,
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatQuantity, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [{ id: "all", label: t("common.all") }, ...TRANSFER_STATUSES.map((status) => ({ id: status, label: statusLabel(status) }))],
    [statusLabel, t],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: tSafe("inventory.adjustments.date", "Date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: tSafe("inventory.list.branch", "Branch"),
        type: "select",
        options: [
          { label: tSafe("inventory.list.allBranches", "All branches"), value: "all" },
          ...locations.map((location) => ({ label: location.name, value: location._id })),
        ],
      },
    ],
    [datePicker, locale, locations, now, tSafe],
  );

  const exportAction = useListExportAction("/api/inventory/transfers");
  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("inventory.transfers.title", "Transfers"),
        importExportAction: exportAction,
        addAction: can.transfer
          ? {
              id: "add",
              label: tSafe("inventory.transfers.create", "Create transfer"),
              icon: <Plus className="h-4 w-4" />,
              href: "/inventory/transfers/new",
            }
          : undefined,
        // Ask another branch for stock: it approves, then ships.
        secondaryActions: can.transfer
          ? [{ id: "request", label: tSafe("inventory.transfers.request.formTitle", "Request stock"), icon: <Inbox className="h-4 w-4" />, href: "/inventory/transfers/request" }]
          : [],
      }),
    [exportAction, can.transfer, tSafe],
  );

  const rowActions = (row: TransferListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/inventory/transfers/${row.id}`) },
  ];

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
      searchPlaceholder={tSafe("inventory.transfers.search", "Search by transfer number, branch or reference")}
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
      sortColumn={list.sortBy}
      sortDirection={list.sortOrder}
      onSortChange={list.handleSortChange}
      pagination={list.pagination}
      onPageChange={list.handlePageChange}
      onPageSizeChange={list.handlePageSizeChange}
      onRowClick={(row) => router.push(`/inventory/transfers/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("inventory.transfers.empty", "No transfers found")}
    />
  );
}
