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
import { AdjustmentStatusBadge, useAdjustmentReasonLabel, useFormatSigned } from "@/components/inventory/inventory-ui";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { AdjustmentView } from "@/lib/inventory/adjustments";
import { useCurrency } from "@/providers/currency-provider";

interface AdjustmentsDataTableProps {
  data: AdjustmentView[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  locations: Array<{ _id: string; name: string }>;
  can: { adjust: boolean; viewCost: boolean };
  pendingCount: number;
}

/** Inventory → Adjustments: who changed what, why, and what waits for approval. */
export function AdjustmentsDataTable({ data, pagination, now, locations, can, pendingCount }: AdjustmentsDataTableProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const reasonLabel = useAdjustmentReasonLabel();
  const formatSigned = useFormatSigned();
  const { formatPrice } = useCurrency();

  const list = useListNavigation<AdjustmentView>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "createdAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<AdjustmentView>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("inventory.adjustments.number", "Number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            {/* The status column is hidden on a phone: it rides under the number. */}
            <div className="mt-1 md:hidden">
              <AdjustmentStatusBadge status={row.status} />
            </div>
          </div>
        ),
        className: "w-[140px]",
      },
      {
        id: "createdAt",
        sortable: true,
        header: tSafe("inventory.adjustments.date", "Date"),
        cell: (row) => <DateCell date={row.createdAt} format="medium" />,
        className: "w-[150px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "location",
        header: tSafe("inventory.list.branch", "Branch"),
        cell: (row) => <TextCell value={row.locationName} />,
        className: "w-[160px]",
      },
      {
        id: "reason",
        header: tSafe("inventory.adjustments.reason", "Reason"),
        cell: (row) => <TextCell value={reasonLabel(row.reason)} />,
        className: "w-[170px]",
      },
      {
        id: "items",
        header: tSafe("inventory.adjustments.itemsTitle", "Items"),
        cell: (row) => (
          <span className="text-sm">
            {row.lines.length === 1
              ? row.lines[0].variantName
                ? `${row.lines[0].productName} / ${row.lines[0].variantName}`
                : row.lines[0].productName
              : tSafe("inventory.adjustments.itemCount", "{count, plural, one {# item} other {# items}}", { count: row.lines.length })}
          </span>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "units",
        header: tSafe("inventory.adjustments.units", "Units"),
        cell: (row) => (
          <span className={row.totalQtyChange < 0 ? "font-medium text-status-danger-ink" : "font-medium text-status-success-ink"}>
            {formatSigned(row.totalQtyChange)}
          </span>
        ),
        className: "w-[90px] text-end",
        headerClassName: "text-end",
      },
      ...(can.viewCost
        ? [
            {
              id: "value",
              header: tSafe("inventory.list.value", "Value"),
              cell: (row: AdjustmentView) => (
                <TextCell value={row.totalValueChange !== undefined ? formatPrice(row.totalValueChange) : null} className="text-end tabular-nums" />
              ),
              className: "w-[130px] text-end hidden xl:table-cell",
              headerClassName: "text-end hidden xl:table-cell",
              role: "money",
            } satisfies DataTableColumn<AdjustmentView>,
          ]
        : []),
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => <AdjustmentStatusBadge status={row.status} look="cell" />,
        className: "w-[190px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
        role: "status",
      },
    ],
    [can.viewCost, formatPrice, formatSigned, reasonLabel, t, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      {
        id: "pending",
        label: pendingCount > 0 ? `${tSafe("inventory.adjustmentStatus.pending", "Waiting for approval")} (${pendingCount})` : tSafe("inventory.adjustmentStatus.pending", "Waiting for approval"),
      },
      { id: "applied", label: tSafe("inventory.adjustmentStatus.applied", "Applied") },
      { id: "rejected", label: tSafe("inventory.adjustmentStatus.rejected", "Rejected") },
    ],
    [pendingCount, t, tSafe],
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

  const exportAction = useListExportAction("/api/inventory/adjustments");
  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("inventory.adjustments.title", "Stock adjustments"),
        importExportAction: exportAction,
        addAction: can.adjust
          ? {
              id: "add",
              label: tSafe("inventory.adjustments.new", "New adjustment"),
              icon: <Plus className="h-4 w-4" />,
              href: "/inventory/adjustments/new",
            }
          : undefined,
      }),
    [exportAction, can.adjust, tSafe],
  );

  const rowActions = (row: AdjustmentView): DataTableAction[] => [
    {
      id: "open",
      next: true,
      label: t("common.view"),
      icon: <Eye className="h-4 w-4" />,
      onClick: () => router.push(`/inventory/adjustments/${row.id}`),
    },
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
      rowHref={(row) => `/inventory/adjustments/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("inventory.adjustments.empty", "No stock adjustments yet")}
    />
  );
}
