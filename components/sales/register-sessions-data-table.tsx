"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { DataTable, DateCell, TextCell, type DataTableAction, type DataTableColumn, type DataTableFilter, type DataTableTab } from "@/components/ui/data-table";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useListExportAction } from "@/components/common/list-export-action";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import { SessionStatusBadge } from "@/components/sales/sales-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { cn } from "@/lib/utils";
import type { RegisterSessionView } from "@/lib/pos/register-session-dto";
import { SESSION_COUNT_RESULTS } from "@/lib/sales/sale-types";
import type { BranchOption, CashierOption, RegisterOption } from "@/lib/sales/sale-screens";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface RegisterSessionsDataTableProps {
  data: RegisterSessionView[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  branches: BranchOption[];
  registers: RegisterOption[];
  /** Everyone who opened or closed a drawer. */
  people: CashierOption[];
  /** The server's clock (ISO), so the date picker's "today" matches the list it filtered. */
  now: string;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
}

/** The URL params that narrow the list besides the status tab and the search; the export sends the same ones. */
const FILTER_IDS = ["location", "date", "register", "openedBy", "closedBy", "result"];

const RESULT_FALLBACKS: Record<(typeof SESSION_COUNT_RESULTS)[number], string> = { balanced: "Balanced", short: "Short", over: "Over" };

/** From this many hours a drawer still open is likely forgotten, so its age turns amber. */
const LONG_OPEN_HOURS = 12;

/** How long an open drawer has been open ("40 min open", "21 h open", "5 d open"), amber once past `LONG_OPEN_HOURS`. */
function OpenAge({ openedAt, now, tSafe }: { openedAt: string | Date; now: string; tSafe: ReturnType<typeof useFallbackTranslator> }) {
  const minutes = Math.max(0, Math.floor((new Date(now).getTime() - new Date(openedAt).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const long = hours >= LONG_OPEN_HOURS;
  const label =
    hours < 1
      ? tSafe("sales.sessions.openAge.minutes", "{count} min open", { count: minutes })
      : hours < 48
        ? tSafe("sales.sessions.openAge.hours", "{count} h open", { count: hours })
        : tSafe("sales.sessions.openAge.days", "{count} d open", { count: Math.floor(hours / 24) });
  return (
    <span
      className={cn("whitespace-nowrap rounded-full px-1.5 text-micro tabular-nums", long ? "bg-status-warning-soft text-status-warning-ink" : "text-ink-3")}
      title={long ? tSafe("sales.sessions.openAge.longHint", "Open a long time. Was it left open by mistake?") : undefined}
    >
      {label}
    </span>
  );
}

/** Sales → Register sessions: every drawer opened at the viewer's branches, with how its count came out. */
export function RegisterSessionsDataTable({ data, pagination, branches, registers, people, now, timeZone }: RegisterSessionsDataTableProps) {
  const t = useTranslations();
  const ts = useTranslations("sales.sessions");
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter(data[0]?.currency);
  const list = useListNavigation<RegisterSessionView>({ items: data, pagination, filterIds: FILTER_IDS, defaultSortBy: "openedAt", defaultSortOrder: "desc", defaultPageSize: 20 });

  const columns = useMemo<DataTableColumn<RegisterSessionView>[]>(
    () => [
      {
        id: "number",
        header: ts("columns.number"),
        cell: (row) => (
          <div>
            <span className="font-mono text-small font-medium text-foreground">{row.number}</span>
          </div>
        ),
        className: "w-[140px]",
        phone: "sub",
      },
      {
        id: "register",
        header: ts("columns.register"),
        cell: (row) => (
          <div className="text-small">
            <div>{row.registerName}</div>
            <div className="text-caption text-ink-3 max-sm:hidden">{row.locationName}</div>
          </div>
        ),
        phone: "title",
      },
      {
        id: "opened",
        header: ts("columns.opened"),
        cell: (row) => (
          <div className="text-small">
            <DateCell date={row.openedAt} format="datetime" timeZone={timeZone} />
            <div className="text-caption text-ink-3">{row.openedBy ?? ""}</div>
          </div>
        ),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "closed",
        header: ts("columns.closed"),
        cell: (row) =>
          row.closedAt ? (
            <div className="text-small">
              <DateCell date={row.closedAt} format="datetime" timeZone={timeZone} />
              <div className="text-caption text-ink-3">{row.closedBy ?? ""}</div>
            </div>
          ) : (
            <TextCell value={null} />
          ),
        className: "hidden lg:table-cell",
        headerClassName: "hidden lg:table-cell",
      },
      { id: "sales", header: ts("columns.sales"), cell: (row) => <span className="tabular-nums">{row.closing?.salesCount ?? row.totals?.salesCount ?? 0}</span>, className: "w-[80px] text-end hidden xl:table-cell", headerClassName: "text-end hidden xl:table-cell" },
      {
        id: "expected",
        header: ts("columns.expectedCash"),
        cell: (row) => <span className="tabular-nums">{fp(row.closing?.expected.cash ?? row.totals?.expectedCash ?? row.openingFloat)}</span>,
        className: "w-[120px] text-end",
        headerClassName: "text-end",
        phone: "end",
      },
      {
        id: "variance",
        header: ts("columns.variance"),
        cell: (row) =>
          row.closing ? (
            <span className={cn("font-semibold tabular-nums", row.closing.totalVariance < 0 && "text-status-danger-ink", row.closing.totalVariance > 0 && "text-status-warning-ink")}>{fp(row.closing.totalVariance)}</span>
          ) : (
            <TextCell value={null} />
          ),
        className: "w-[110px] text-end hidden md:table-cell",
        headerClassName: "text-end hidden md:table-cell",
      },
      {
        id: "status",
        header: t("common.status"),
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-1">
            <SessionStatusBadge status={row.status} look="cell" />
            {row.status === "open" && <OpenAge openedAt={row.openedAt} now={now} tSafe={tSafe} />}
          </div>
        ),
        className: "w-[170px]",
        role: "status",
        phone: "end",
      },
    ],
    [fp, now, t, tSafe, timeZone, ts],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: t("common.all") },
      { id: "open", label: ts("open") },
      { id: "closed", label: ts("closed") },
    ],
    [t, ts],
  );
  const datePicker = useMemo(() => periodPickerConfig(tSafe, locale, new Date(now)), [locale, now, tSafe]);
  const filters = useMemo<DataTableFilter[]>(() => {
    const all = (label: string) => ({ label, value: "all" });
    const named = (rows: Array<{ _id: string; name: string }>) => rows.map((row) => ({ label: row.name, value: row._id }));
    // A select with nothing to choose from is left out: no registers yet, no drawer opened yet.
    const select = (id: string, label: string, allLabel: string, rows: Array<{ _id: string; name: string }>): DataTableFilter[] =>
      rows.length ? [{ id, label, type: "select", options: [all(allLabel), ...named(rows)] }] : [];
    return [
      { id: "date", label: tSafe("sales.sessions.filters.date", "Opened on"), type: "date", date: { locale, ...datePicker, maxDate: new Date(now) } },
      { id: "location", label: ts("columns.branch"), type: "select", options: [all(ts("allBranches")), ...named(branches)] },
      ...select("register", ts("columns.register"), tSafe("sales.sessions.filters.allRegisters", "All registers"), registers),
      ...select("openedBy", tSafe("sales.sessions.filters.openedBy", "Opened by"), tSafe("sales.sessions.filters.anyone", "Anyone"), people),
      ...select("closedBy", tSafe("sales.sessions.filters.closedBy", "Closed by"), tSafe("sales.sessions.filters.anyone", "Anyone"), people),
      {
        id: "result",
        label: tSafe("sales.sessions.filters.result", "Cash count"),
        type: "select",
        options: [
          all(tSafe("sales.sessions.filters.allResults", "Any result")),
          ...SESSION_COUNT_RESULTS.map((result) => ({ label: tSafe(`sales.sessions.filters.${result}`, RESULT_FALLBACKS[result]), value: result })),
        ],
      },
    ];
  }, [branches, datePicker, locale, now, people, registers, tSafe, ts]);
  // Every list's Export menu: CSV or PDF of every session the status tab, search and filters select — not only this page.
  const exportAction = useListExportAction("/api/sales/register-sessions/export");

  const tableHeader = useMemo(
    () =>
      buildAdminCommerceTableHeader({
        title: ts("title"),
        importExportAction: exportAction,
      }),
    [exportAction, ts],
  );
  const rowActions = (row: RegisterSessionView): DataTableAction[] => [{ id: "open", label: t("common.view"), icon: <Eye className="h-4 w-4" />, onClick: () => router.push(`/sales/register-sessions/${row._id}`) }];

  return (
    <DataTable
      data={list.items}
      columns={columns}
      keyField="_id"
      isLoading={list.isLoading}
      loadingMode="rows"
      title={tableHeader.title}
      tabs={tabs}
      activeTab={list.activeTab}
      onTabChange={list.handleTabChange}
      actions={tableHeader.actions}
      toolbarActions={tableHeader.toolbarActions}
      searchable
      searchPlaceholder={tSafe("sales.sessions.searchPlaceholder", "Search by session number")}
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
      onRowClick={(row) => router.push(`/sales/register-sessions/${row._id}`)}
      rowActions={rowActions}
      rowActionsHeader={t("common.actions")}
      rowActionsVariant="dropdown"
      emptyMessage={ts("empty")}
    />
  );
}
