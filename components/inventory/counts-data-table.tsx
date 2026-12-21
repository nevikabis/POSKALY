"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Plus } from "@/components/icons/i/plus";
import {
  DataTable,
  DateCell,
  TextCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { CountStatusBadge, useCountStatusLabel, useFormatSigned } from "@/components/inventory/inventory-ui";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { STOCK_COUNT_STATUSES } from "@/lib/inventory/count-rules";
import type { StockCountListRow } from "@/lib/inventory/counts";

interface CountsDataTableProps {
  data: StockCountListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  locations: Array<{ _id: string; name: string }>;
  can: { count: boolean };
}

/** Inventory → Stock counts: open sheets, counts waiting for approval, and the ones applied. */
export function CountsDataTable({ data, pagination, now, locations, can }: CountsDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const statusLabel = useCountStatusLabel();
  const formatSigned = useFormatSigned();

  const list = useListNavigation<StockCountListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "createdAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<StockCountListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("inventory.adjustments.number", "Number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <div className="mt-1 md:hidden">
              <CountStatusBadge status={row.status} />
            </div>
          </div>
        ),
        className: "w-[150px]",
      },
      { id: "location", header: tSafe("inventory.list.branch", "Branch"), cell: (row) => <TextCell value={row.location.name} />, className: "w-[170px]" },
      {
        id: "scope",
        header: tSafe("inventory.counts.scope", "Scope"),
        cell: (row) => (
          <TextCell value={row.scope === "full" ? tSafe("inventory.counts.scopeFull", "Full count") : tSafe("inventory.counts.scopePartial", "Partial count")} />
        ),
        className: "w-[140px] hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "progress",
        header: tSafe("inventory.counts.progress", "Counted"),
        cell: (row) => (
          <span className="text-sm">
            {tSafe("inventory.counts.progressOf", "{counted} of {lines}", { counted: row.summary.countedLines, lines: row.summary.lines })}
          </span>
        ),
        className: "w-[120px]",
      },
      {
        id: "variance",
        header: tSafe("inventory.counts.differences", "Differences"),
        cell: (row) =>
          row.summary.varianceLines > 0 ? (
            <span className={row.summary.netVariance < 0 ? "text-status-danger-ink" : "text-status-success-ink"}>
              {tSafe("inventory.counts.differenceSummary", "{lines} lines, {units} units", {
                lines: row.summary.varianceLines,
                units: formatSigned(row.summary.netVariance),
              })}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <CountStatusBadge status={row.status} look="cell" />,
        className: "w-[180px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        role: "status",
      },
      {
        id: "createdAt",
        sortable: true,
        header: tSafe("inventory.adjustments.date", "Date"),
        cell: (row) => <DateCell date={row.createdAt} format="medium" />,
        className: "w-[130px] hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
    ],
    [formatSigned, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [{ id: "all", label: t("common.all") }, ...STOCK_COUNT_STATUSES.map((status) => ({ id: status, label: statusLabel(status) }))],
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

  const exportAction = useListExportAction("/api/inventory/counts");
  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("inventory.counts.title", "Stock counts"),
        importExportAction: exportAction,
        addAction: can.count
          ? { id: "add", label: tSafe("inventory.counts.start", "Start a count"), icon: <Plus className="h-4 w-4" />, href: "/inventory/counts/new" }
          : undefined,
      }),
    [exportAction, can.count, tSafe],
  );

  const rowActions = (row: StockCountListRow): DataTableAction[] => [
    { id: "open", next: true, label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/inventory/counts/${row.id}`) },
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
      searchPlaceholder={tSafe("inventory.adjustments.search", "Search by number")}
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
      rowHref={(row) => `/inventory/counts/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("inventory.counts.empty", "No stock counts yet")}
    />
  );
}
