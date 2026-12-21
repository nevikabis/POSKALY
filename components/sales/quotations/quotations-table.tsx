"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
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
import { QuotationEndsSoonChip, QuotationStatusBadge, useQuotationStatusLabel } from "@/components/sales/quotations/quotation-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { QuotationListRow } from "@/lib/sales/quotations/quotations";
import { useCurrency } from "@/providers/currency-provider";

/**
 * Sales → Quotations (docs/QUOTATION_PLAN.md §4.7): every quotation at the
 * viewer's branches, by status (Expired read from the last day, P6), with
 * search, the branch, the Date filter on the issue day and the CSV/PDF of the
 * list as filtered. A last day three days off or nearer shows an amber chip; a
 * converted one links its sale.
 */
export function QuotationsTable({
  data,
  pagination,
  branches,
  now,
  canCreate,
}: {
  data: QuotationListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: Array<{ _id: string; name: string }>;
  /** The server's clock, so the Date filter's periods are the ones the list was read for. */
  now: string;
  canCreate: boolean;
}) {
  const t = useTranslations("quotations.screens");
  const tc = useTranslations("common");
  const locale = useLocale();
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const statusLabel = useQuotationStatusLabel();

  const list = useListNavigation<QuotationListRow>({
    items: data,
    pagination,
    filterIds: ["date", "location"],
    defaultSortBy: "issuedOn",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<QuotationListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: t("columns.number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-small font-medium">{row.number}</span>
            {row.revision > 1 ? <span className="ms-1.5 text-caption text-ink-3">{t("rev", { revision: row.revision })}</span> : null}
            <div className="mt-1 flex flex-wrap items-center gap-2 md:hidden">
              <QuotationStatusBadge status={row.listStatus} />
              <span className="text-caption tabular-nums">{formatPrice(row.total)}</span>
            </div>
          </div>
        ),
        className: "w-[150px]",
      },
      {
        id: "issuedOn",
        sortable: true,
        header: t("columns.issuedOn"),
        cell: (row) => <DateCell date={row.issuedOn} format="medium" timeZone="UTC" />,
        className: "w-[120px] hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "customer",
        sortable: true,
        header: t("columns.customer"),
        cell: (row) => (
          <div className="min-w-[10rem]">
            <p className="text-small font-medium">{row.customer.name}</p>
            <p className="text-caption text-ink-3">{[row.customer.phone, row.location.name].filter(Boolean).join(" · ")}</p>
          </div>
        ),
      },
      {
        id: "salesperson",
        header: t("columns.salesperson"),
        cell: (row) => (row.salesperson ? <span className="text-small">{row.salesperson.name}</span> : <span className="text-ink-3">—</span>),
        className: "hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
      {
        id: "total",
        sortable: true,
        header: t("columns.total"),
        cell: (row) => <span className="tabular-nums">{formatPrice(row.total)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "validUntil",
        sortable: true,
        header: t("columns.validUntil"),
        cell: (row) => (
          <div className="flex flex-col items-start gap-1 text-small">
            <DateCell date={row.validUntil} format="medium" timeZone="UTC" />
            <QuotationEndsSoonChip daysLeft={row.daysLeft} />
          </div>
        ),
        className: "w-[140px]",
      },
      {
        id: "status",
        header: tc("status"),
        cell: (row) => <QuotationStatusBadge status={row.listStatus} />,
        className: "w-[120px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "sale",
        header: t("columns.sale"),
        cell: (row) =>
          row.convertedSale ? (
            <Link
              href={`/sales/${row.convertedSale.id}`}
              className="font-mono text-small underline-offset-4 hover:underline"
              onClick={(event) => event.stopPropagation()}
            >
              {row.convertedSale.number}
            </Link>
          ) : (
            <span className="text-ink-3">—</span>
          ),
        className: "w-[130px] hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
    ],
    [formatPrice, t, tc],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: tc("all") },
      { id: "draft", label: statusLabel("draft") },
      { id: "sent", label: statusLabel("sent") },
      { id: "accepted", label: statusLabel("accepted") },
      { id: "expired", label: statusLabel("expired") },
      { id: "converted", label: statusLabel("converted") },
      { id: "closed", label: t("tabs.closed") },
    ],
    [statusLabel, t, tc],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: t("columns.issuedOn"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      {
        id: "location",
        label: t("filters.branch"),
        type: "select",
        options: [{ label: t("filters.allBranches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch._id }))],
      },
    ],
    [branches, datePicker, locale, now, t],
  );

  // The file holds every quotation the tab, search, date and branch select — not only this page.
  const exportAction = useListExportAction("/api/sales/quotations/export");

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: t("list.title"),
        addAction: canCreate ? { id: "add", label: t("list.create"), icon: <Plus className="h-4 w-4" />, href: "/sales/quotations/new" } : undefined,
        importExportAction: exportAction,
      }),
    [canCreate, exportAction, t],
  );

  const rowActions = (row: QuotationListRow): DataTableAction[] => [
    { id: "open", label: tc("view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/sales/quotations/${row.id}`) },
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
      searchPlaceholder={t("list.search")}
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
      onRowClick={(row) => router.push(`/sales/quotations/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader={tc("actions")}
      rowActionsVariant="dropdown"
      emptyMessage={t("list.empty")}
    />
  );
}
