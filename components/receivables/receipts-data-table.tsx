"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Eye } from "@/components/icons/i/eye";
import { FileText } from "@/components/icons/i/file-text";
import { Plus } from "@/components/icons/i/plus";
import { Users } from "@/components/icons/i/users";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  DateCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableTab,
} from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { ReceiptStatusBadge, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { CustomerReceiptListRow } from "@/lib/receivables/customer-receipts";

interface ReceiptsDataTableProps {
  data: CustomerReceiptListRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  /** The server's clock (ISO): the date filter's presets count from it. */
  now?: string;
  locations: Array<{ _id: string; name: string }>;
  /** The viewer holds `sales.receipt`: the "Receive payment" button. */
  canReceive: boolean;
  /** Whether the viewer reads every customer's dues (Accounting → Receivables). */
  canSeeAging: boolean;
  /** One customer's receipts (`?customerId=`, from their statement); the name when a row tells it. */
  customerFilter?: { id: string; name: string | null } | null;
}

/**
 * Accounting → Customer receipts: money customers paid toward what they owe, newest first, at the viewer's
 * branches; a period (the shared date filter) and the filtered list as a CSV or PDF (Money review, C2 item 5).
 */
export function ReceiptsDataTable({ data, pagination, now, locations, canReceive, canSeeAging, customerFilter = null }: ReceiptsDataTableProps) {
  const { t, tSafe, methodLabel } = useReceivablesLabels();
  const money = useMoney();
  const router = useRouter();
  const locale = useLocale();
  // Fixed for the page's life: the presets would otherwise move on every render.
  const clock = useMemo(() => (now ? new Date(now) : new Date()), [now]);

  const list = useListNavigation<CustomerReceiptListRow>({
    items: data,
    pagination,
    filterIds: ["location", "advance", "date"],
    defaultSortBy: "receivedAt",
    defaultSortOrder: "desc",
    defaultPageSize: 20,
  });

  const columns = useMemo<DataTableColumn<CustomerReceiptListRow>[]>(
    () => [
      {
        id: "number",
        sortable: true,
        header: tSafe("receivables.receipts.number", "Number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-sm font-medium">{row.number}</span>
            <div className="mt-0.5 text-xs text-muted-foreground md:hidden">
              <DateCell date={row.receivedAt} format="medium" />
            </div>
            <div className="mt-0.5 text-xs font-medium tabular-nums md:hidden">{money(row.amount)}</div>
          </div>
        ),
        className: "w-[130px]",
      },
      {
        id: "receivedAt",
        sortable: true,
        header: tSafe("receivables.receipts.date", "Date"),
        cell: (row) => <DateCell date={row.receivedAt} format="medium" />,
        className: "w-[120px] hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "customer",
        sortable: true,
        header: tSafe("receivables.receipts.customer", "Customer"),
        cell: (row) => (
          <div className="min-w-[8rem]">
            <p className="text-sm font-medium">{row.customer.name}</p>
            <p className="text-xs text-muted-foreground xl:hidden">
              {row.location.name}
              <span className="lg:hidden"> · {methodLabel(row.method)}</span>
            </p>
          </div>
        ),
      },
      {
        id: "branch",
        header: tSafe("receivables.receipts.branch", "Branch"),
        cell: (row) => <span className="text-sm">{row.location.name}</span>,
        className: "hidden xl:table-cell",
        headerClassName: "hidden xl:table-cell",
      },
      {
        id: "method",
        header: tSafe("receivables.receipts.method", "Method"),
        cell: (row) => (
          <div>
            <span className="text-sm">{methodLabel(row.method)}</span>
            {row.reference ? <p className="max-w-[10rem] truncate text-xs text-muted-foreground">{row.reference}</p> : null}
          </div>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "amount",
        sortable: true,
        header: tSafe("receivables.receipts.amount", "Amount"),
        cell: (row) => <span className="font-medium tabular-nums">{money(row.amount)}</span>,
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "applied",
        header: tSafe("receivables.receipts.applied", "Applied"),
        cell: (row) => (
          <div className="tabular-nums">
            {money(row.allocatedAmount)}
            {row.sales > 0 ? (
              <p className="text-xs text-muted-foreground">
                {tSafe("receivables.receipts.duesCount", "{count, plural, one {# due} other {# dues}}", { count: row.sales })}
              </p>
            ) : null}
          </div>
        ),
        className: "text-end hidden lg:table-cell",
        headerClassName: "text-end hidden lg:table-cell",
      },
      {
        id: "advance",
        header: tSafe("receivables.receipts.advance", "Advance"),
        cell: (row) =>
          row.status === "posted" && row.unallocatedAmount > 0 ? (
            <span className="tabular-nums text-status-info-ink">{money(row.unallocatedAmount)}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        className: "text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "status",
        header: tSafe("receivables.receipts.status", "Status"),
        cell: (row) => <ReceiptStatusBadge status={row.status} look="cell" />,
        className: "w-[110px]",
      },
    ],
    [methodLabel, money, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "posted", label: tSafe("receivables.status.posted", "Received") },
      { id: "reversed", label: tSafe("receivables.status.reversed", "Reversed") },
    ],
    [t, tSafe],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, clock), [clock, locale, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        id: "location",
        label: tSafe("receivables.receipts.branch", "Branch"),
        type: "select",
        options: [
          { label: tSafe("receivables.receipts.allBranches", "All branches"), value: "all" },
          ...locations.map((location) => ({ label: location.name, value: location._id })),
        ],
      },
      {
        id: "advance",
        label: tSafe("receivables.receipts.advance", "Advance"),
        type: "select",
        options: [
          { label: tSafe("receivables.receipts.allReceipts", "All receipts"), value: "all" },
          { label: tSafe("receivables.receipts.withAdvance", "With an advance"), value: "1" },
        ],
      },
      {
        id: "date",
        label: tSafe("receivables.receipts.date", "Date"),
        type: "date",
        date: { locale, ...datePicker, maxDate: clock },
      },
    ],
    [clock, datePicker, locale, locations, tSafe],
  );

  // The file is the list as filtered here (search, status, branch, advance, customer, days), every page of it.
  const searchParams = useSearchParams();
  const exportQuery = useMemo(() => {
    const params: Record<string, string> = {};
    for (const key of ["search", "status", "location", "advance", "customerId", "date"]) {
      const value = searchParams.get(key);
      if (value && value !== "all") params[key] = value;
    }
    return params;
  }, [searchParams]);
  const { busy: exporting, download } = useReportDownload("/api/accounting/receipts", exportQuery);

  const header = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: tSafe("receivables.receipts.title", "Customer receipts"),
        secondaryActions: canSeeAging
          ? [{ id: "aging", label: tSafe("receivables.aging.title", "Receivables"), icon: <Users className="h-4 w-4" />, href: "/accounting/receivables" }]
          : [],
        addAction: canReceive
          ? { id: "add", label: tSafe("receivables.receipts.new", "Receive payment"), icon: <Plus className="h-4 w-4" />, href: "/accounting/receipts/new" }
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
    [canReceive, canSeeAging, download, exporting, tSafe],
  );

  const rowActions = (row: CustomerReceiptListRow): DataTableAction[] => [
    { id: "open", label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/accounting/receipts/${row.id}`) },
  ];

  const table = (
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
      searchPlaceholder={tSafe("receivables.receipts.search", "Search by number, customer, reference or sale")}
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
      rowHref={(row) => `/accounting/receipts/${row.id}`}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={tSafe("receivables.receipts.empty", "No receipts yet: a customer's payment toward what they owe shows here")}
    />
  );

  if (!customerFilter) return table;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="receipts-customer-filter">
        <span>
          {customerFilter.name
            ? tSafe("receivables.receipts.ofCustomer", "Receipts of {name}", { name: customerFilter.name })
            : tSafe("receivables.receipts.ofOneCustomer", "One customer's receipts")}
        </span>
        <Link href={`/customers/${customerFilter.id}`} className="text-action-ink underline-offset-4 hover:underline">
          {tSafe("receivables.receipts.openCustomer", "Open the customer")}
        </Link>
        <Button type="button" variant="ghost" size="sm" className="ms-auto" onClick={() => list.handleFilterChange("customerId", "all")}>
          <X className="me-1 h-4 w-4" />
          {tSafe("receivables.receipts.everyCustomer", "Every customer")}
        </Button>
      </div>
      {table}
    </div>
  );
}
