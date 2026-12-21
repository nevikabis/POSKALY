"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Eye } from "@/components/icons/i/eye";
import { FileText } from "@/components/icons/i/file-text";
import { Plus } from "@/components/icons/i/plus";
import { DataTable, TextCell, type DataTableAction, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/common/status-badge";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { JOURNAL_SOURCE_KINDS, type JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { JournalRow } from "@/lib/accounting/journal-read";

interface JournalsDataTableProps {
  data: JournalRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  locations: Array<{ _id: string; name: string }>;
  canPost: boolean;
  now: string;
  /** HRM: source kinds not offered in the filter (HR's, while HR is off). */
  hiddenSources?: readonly JournalSourceKind[];
}

/** Accounting → Journals: every journal, newest first, with what caused it. */
export function JournalsDataTable({ data, pagination, locations, canPost, now, hiddenSources }: JournalsDataTableProps) {
  const { t, tSafe, sourceLabel } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const locale = useLocale();

  const list = useListNavigation<JournalRow>({
    items: data,
    pagination,
    filterIds: ["source", "location", "date"],
    defaultSortBy: "day",
    defaultSortOrder: "desc",
    defaultPageSize: 25,
  });

  const columns = useMemo<DataTableColumn<JournalRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("accounting.journals.number", "Number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-small font-medium">{row.number}</span>
            <div className="mt-0.5 text-caption text-ink-3 md:hidden">{row.day}</div>
          </div>
        ),
        className: "w-[130px]",
      },
      {
        id: "day",
        sortable: true,
        header: tSafe("accounting.journals.date", "Date"),
        cell: (row) => (
          <div className="whitespace-nowrap text-sm">
            {row.day}
            {row.redirectedFrom ? (
              <div className="text-xs text-status-warning-ink">
                {tSafe("accounting.journals.redirectedShort", "for {period}", { period: row.redirectedFrom })}
              </div>
            ) : null}
          </div>
        ),
        className: "w-[120px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "source",
        header: tSafe("accounting.journals.source", "Source"),
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm">{sourceLabel(row.source.kind)}</span>
            {row.source.ref ? <span className="font-mono text-caption text-ink-3">{row.source.ref}</span> : null}
            {row.reversal ? <StatusBadge domain="journal" state="reversal" look="cell" label={tSafe("accounting.journals.reversal", "Reversal")} /> : null}
          </div>
        ),
        className: "w-[220px]",
      },
      {
        id: "memo",
        header: tSafe("accounting.journals.memo", "Memo"),
        cell: (row) => <TextCell value={row.memo || null} />,
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "amount",
        header: tSafe("accounting.journals.amount", "Amount"),
        cell: (row) => <span className="font-medium tabular-nums">{money(row.amount)}</span>,
        className: "w-[130px] text-end",
        headerClassName: "text-end",
      },
    ],
    [money, sourceLabel, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "source",
        label: tSafe("accounting.journals.source", "Source"),
        type: "select",
        options: [
          { label: tSafe("accounting.journals.allSources", "Everything"), value: "all" },
          ...JOURNAL_SOURCE_KINDS.filter((kind) => !hiddenSources?.includes(kind)).map((kind) => ({ label: sourceLabel(kind), value: kind })),
        ],
      },
      {
        id: "location",
        label: tSafe("accounting.journals.branch", "Branch"),
        type: "select",
        options: [
          { label: tSafe("accounting.journals.allBranches", "All branches"), value: "all" },
          ...locations.map((location) => ({ label: location.name, value: location._id })),
        ],
      },
      {
        id: "date",
        label: tSafe("accounting.journals.date", "Date"),
        type: "date",
        date: { locale, ...datePicker, maxDate: new Date(now) },
      },
    ],
    [datePicker, hiddenSources, locale, locations, now, sourceLabel, tSafe],
  );

  // The file is the list as filtered here (search, source, branch, days, account), every page of it.
  const searchParams = useSearchParams();
  const exportQuery = useMemo(() => {
    const params: Record<string, string> = {};
    for (const key of ["search", "source", "location", "date", "account"]) {
      const value = searchParams.get(key);
      if (value && value !== "all") params[key] = value;
    }
    return params;
  }, [searchParams]);
  const { busy: exporting, download } = useReportDownload("/api/accounting/journals", exportQuery);

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("accounting.journals.title", "Journals"),
        addAction: canPost
          ? { id: "add", label: tSafe("accounting.journals.new", "New journal"), icon: <Plus className="h-4 w-4" />, href: "/accounting/journals/new" }
          : undefined,
        importExportAction: {
          id: "export",
          label: exporting ? tSafe("accounting.statements.downloading", "Preparing the file…") : tSafe("admin.productsDataTable.actions.export", "Export"),
          icon: <Download className="h-4 w-4" />,
          variant: "outline",
          disabled: exporting !== null,
          items: [
            { id: "export-csv", label: tSafe("accounting.statements.downloadCsv", "CSV"), icon: <Download className="h-4 w-4" />, onClick: () => void download("csv") },
            { id: "export-pdf", label: tSafe("accounting.statements.downloadPdf", "PDF"), icon: <FileText className="h-4 w-4" />, onClick: () => void download("pdf") },
          ],
        },
      }),
    [canPost, download, exporting, tSafe],
  );

  const rowActions = (row: JournalRow): DataTableAction[] => [
    { id: "open", label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/accounting/journals/${row.id}`) },
  ];

  return (
    <DataTable
      data={list.items}
      columns={columns}
      keyField="id"
      isLoading={list.isLoading}
      loadingMode="rows"
      title={tableHeader.title}
      actions={tableHeader.actions}
      toolbarActions={tableHeader.toolbarActions}
      searchable
      searchPlaceholder={tSafe("accounting.journals.search", "Search by number, document or memo")}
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
      rowHref={(row) => `/accounting/journals/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("accounting.journals.empty", "No journals yet: sales, purchases and stock post them as they happen")}
    />
  );
}
