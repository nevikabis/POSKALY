"use client";

import { useCallback, useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { Repeat } from "@/components/icons/i/repeat";
import { DataTable, DateCell, TextCell, type DataTableAction, type DataTableColumn, type DataTableFilter } from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { useTenderLabel } from "@/components/sales/sales-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import type { BranchOption, CashierOption } from "@/lib/sales/sale-screens";
import type { ReturnRow } from "@/lib/sales/sale-read";
import { EXCHANGE_STATUSES, REFUND_METHODS, RETURN_CONDITIONS, RETURN_REASONS } from "@/lib/sales/sale-types";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { CLINIC_RETURN_REASON_WORDS } from "@/lib/pos/clinic-till-words";

interface ReturnsDataTableProps {
  data: ReturnRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: BranchOption[];
  cashiers: CashierOption[];
  /** The server's clock (ISO), so the date picker's "today" matches the list it filtered. */
  now: string;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
}

/** The URL params that narrow the list; the export sends the same ones. */
const FILTER_IDS = ["location", "date", "method", "reason", "condition", "exchange", "cashier", "amount"];

const REASON_FALLBACKS: Record<(typeof RETURN_REASONS)[number], string> = {
  changed_mind: "Changed their mind",
  wrong_size: "Wrong size or fit",
  wrong_item: "Wrong item",
  damaged: "Damaged or faulty",
  not_as_described: "Not as described",
  other: "Other",
};

const CONDITION_FALLBACKS: Record<(typeof RETURN_CONDITIONS)[number], string> = { sellable: "Sellable", damaged: "Damaged" };

const EXCHANGE_FALLBACKS: Record<(typeof EXCHANGE_STATUSES)[number], string> = {
  pending: "Waiting for a new sale",
  used: "Used in a sale",
  settled: "Settled by hand",
};

/** Sales → Returns: what came back, against which sale, and how it was refunded. */
export function ReturnsDataTable({ data, pagination, branches, cashiers, now, timeZone }: ReturnsDataTableProps) {
  const t = useTranslations();
  const ts = useTranslations("sales");
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const tenderLabel = useTenderLabel();
  const fp = useCurrencyFormatter(data[0]?.currency);
  const list = useListNavigation<ReturnRow>({ items: data, pagination, filterIds: FILTER_IDS, defaultSortBy: "returnedAt", defaultSortOrder: "desc", defaultPageSize: 20 });

  const refundLabel = useCallback(
    (method: string) => (method === "exchange" ? ts("returns.exchange") : method === "store_credit" ? ts("returns.storeCredit") : tenderLabel(method)),
    [tenderLabel, ts],
  );
  // The till's own reasons read as words; anything else came in through the API as free text.
  const reasonLabel = useCallback(
    // Clinic port D (posmic D-944): a clinic's till offers its own reasons (lib/pos/clinic-till-words.ts); named here too.
    (reason: string) =>
      reason in REASON_FALLBACKS
        ? tSafe(`pos.returns.reasons.${reason}`, REASON_FALLBACKS[reason as keyof typeof REASON_FALLBACKS])
        : reason in CLINIC_RETURN_REASON_WORDS
          ? tSafe(`pos.returns.reasons.${reason}`, CLINIC_RETURN_REASON_WORDS[reason as keyof typeof CLINIC_RETURN_REASON_WORDS])
          : reason,
    [tSafe],
  );
  const branchName = useCallback((id: string) => branches.find((branch) => branch._id === id)?.name ?? "", [branches]);

  const columns = useMemo<DataTableColumn<ReturnRow>[]>(
    () => [
      { id: "number", header: ts("columns.number"), cell: (row) => <span className="font-mono text-small font-medium text-foreground">{row.number}</span>, className: "w-[140px]", phone: "sub" },
      { id: "returnedAt", header: ts("columns.date"), cell: (row) => <DateCell date={row.returnedAt} format="datetime" timeZone={timeZone} />, className: "w-[170px] hidden md:table-cell", headerClassName: "hidden md:table-cell" },
      { id: "sale", header: ts("returns.sale"), cell: (row) => <span className="font-mono text-small">{row.saleNumber}</span>, className: "w-[120px] hidden md:table-cell", headerClassName: "hidden md:table-cell" },
      // Who it was for, and where and by whom it was taken back: the sales list's two columns.
      { id: "customer", header: ts("columns.customer"), cell: (row) => <TextCell value={row.customerName || ts("walkIn")} />, className: "min-w-[140px]", phone: "title" },
      {
        id: "where",
        header: ts("columns.where"),
        cell: (row) => (
          <div className="text-small">
            <div>{row.locationName || branchName(row.locationId)}</div>
            {row.cashierName ? <div className="text-caption text-ink-3">{row.cashierName}</div> : null}
          </div>
        ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      {
        id: "lines",
        header: ts("columns.items"),
        cell: (row) => <span className="text-small">{row.lines.length === 1 ? row.lines[0]!.name : ts("itemCount", { count: row.lines.length })}</span>,
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      { id: "reason", header: ts("returns.reason"), cell: (row) => <TextCell value={reasonLabel(row.reason)} />, className: "hidden xl:table-cell", headerClassName: "hidden xl:table-cell" },
      {
        id: "refund",
        header: ts("returns.refund"),
        cell: (row) => (
          <div className="text-end tabular-nums">
            <div className="font-semibold">{fp(row.refund.amount)}</div>
            <div className="text-caption text-ink-3 max-sm:hidden">{refundLabel(row.refund.method)}</div>
          </div>
        ),
        className: "w-[150px] text-end",
        headerClassName: "text-end",
        role: "money",
        phone: "end",
      },
    ],
    [branchName, fp, reasonLabel, refundLabel, timeZone, ts],
  );

  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { id: "date", label: ts("columns.date"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      { id: "location", label: ts("columns.branch"), type: "select", options: [{ label: ts("allBranches"), value: "all" }, ...branches.map((branch) => ({ label: branch.name, value: branch._id }))] },
      {
        id: "method",
        label: tSafe("sales.returns.filters.method", "Refund method"),
        type: "select",
        options: [{ label: tSafe("sales.returns.filters.allMethods", "All methods"), value: "all" }, ...REFUND_METHODS.map((method) => ({ label: refundLabel(method), value: method }))],
      },
      {
        id: "reason",
        label: ts("returns.reason"),
        type: "select",
        options: [{ label: tSafe("sales.returns.filters.allReasons", "All reasons"), value: "all" }, ...RETURN_REASONS.map((reason) => ({ label: reasonLabel(reason), value: reason }))],
      },
      {
        id: "condition",
        label: tSafe("sales.returns.filters.condition", "Condition"),
        type: "select",
        options: [
          { label: tSafe("sales.returns.filters.allConditions", "Any condition"), value: "all" },
          ...RETURN_CONDITIONS.map((condition) => ({ label: tSafe(`sales.returns.filters.${condition}`, CONDITION_FALLBACKS[condition]), value: condition })),
        ],
      },
      {
        id: "exchange",
        label: tSafe("sales.returns.filters.exchange", "Exchange credit"),
        type: "select",
        options: [
          { label: tSafe("sales.returns.filters.allExchanges", "Any exchange status"), value: "all" },
          ...EXCHANGE_STATUSES.map((status) => ({ label: tSafe(`sales.returns.filters.exchange_${status}`, EXCHANGE_FALLBACKS[status]), value: status })),
        ],
      },
      {
        id: "cashier",
        label: tSafe("sales.returns.filters.cashier", "Cashier"),
        type: "select",
        options: [{ label: tSafe("sales.returns.filters.allCashiers", "All cashiers"), value: "all" }, ...cashiers.map((cashier) => ({ label: cashier.name, value: cashier._id }))],
      },
      {
        id: "amount",
        label: tSafe("sales.returns.filters.amount", "Refund amount"),
        type: "range",
        range: { minLabel: tSafe("sales.returns.filters.amountMin", "At least"), maxLabel: tSafe("sales.returns.filters.amountMax", "At most"), applyLabel: tSafe("common.apply", "Apply") },
      },
    ],
    [branches, cashiers, datePicker, locale, now, reasonLabel, refundLabel, tSafe, ts],
  );
  // Every list's Export menu: CSV or PDF of every return the search and filters select — not only this page.
  const exportAction = useListExportAction("/api/sales/returns/export");

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: ts("returns.title"),
        // Q1: what an exchange still owes, and settling it.
        secondaryActions: [
          { id: "exchangeCredits", label: ts("exchangeCredits.title"), icon: <Repeat className="h-4 w-4" />, href: "/sales/returns/exchange-credits" },
        ],
        importExportAction: exportAction,
      }),
    [exportAction, ts],
  );
  const rowActions = (row: ReturnRow): DataTableAction[] => [{ id: "open", label: ts("returns.openSale"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/sales/${row.saleId}`) }];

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
      searchPlaceholder={ts("returns.searchPlaceholder")}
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
      pagination={list.pagination}
      onPageChange={list.handlePageChange}
      onPageSizeChange={list.handlePageSizeChange}
      onRowClick={(row) => router.push(`/sales/${row.saleId}`)}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={ts("returns.empty")}
    />
  );
}
