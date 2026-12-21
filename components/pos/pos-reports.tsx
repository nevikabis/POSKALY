"use client";

import * as React from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import Link from "@/components/language/link";
import { useReportExportAction } from "@/components/reports/report-export-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { WarningBanner } from "@/components/ui/warning-banner";
import { PageHeader } from "@/components/common/page-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import dynamic from "next/dynamic";
import { changeOf } from "@/lib/pos/sales-history-trend";
import { useDateTimeText, type DataTableFilter } from "@/components/ui/data-table";
import { DataTableToolbar } from "@/components/ui/data-table/data-table-toolbar";
import { periodPickerConfig } from "@/components/common/period-picker-config";
import type { DayRange } from "@/components/common/period-picker";
import { ReportTable, type ReportTableColumn } from "@/components/reports/report-table";
import { SessionStatusBadge, useTenderLabel } from "@/components/sales/sales-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { DashboardPeriodKey } from "@/lib/dates/dashboard-period";
import { dayToLocalDate, localDateToDay, parseDayRange } from "@/lib/dates/date-filter";
import { reportPresetPeriod } from "@/lib/reports/report-period";
import { cn } from "@/lib/utils";
import type { POSReport, POSReportMoneyRow, POSReportRow, POSReportSession } from "@/lib/pos/pos-reports";
import {
  parseSalesHistoryQuery,
  salesHistoryApiSearch,
  salesHistorySearch,
  salesListHref,
  sessionsListHref,
  SALES_HISTORY_PRESETS,
  type SalesHistoryPeriod,
  type SalesHistoryPreset,
  type SalesHistoryQuery,
} from "@/lib/pos/sales-history-query";

/** The hub's bar chart (one look for every report), loaded when a chart is drawn. */
const ReportChart = dynamic(() => import("@/components/reports/report-chart").then((module) => module.ReportChart), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full sm:h-72" />,
});

/** The hub's presets Sales History offers, by the shared periods' names: one list, in one order and the same words, as every list's Date filter. */
const PRESET_PERIOD: Record<SalesHistoryPreset, DashboardPeriodKey> = {
  today: "today",
  yesterday: "yesterday",
  last_7_days: "week",
  last_30_days: "last30",
  this_month: "month",
};

const presetDays = (preset: SalesHistoryPreset, today: string): DayRange => {
  const { from, to } = reportPresetPeriod(preset, today);
  return { from, to };
};

const daysOf = (period: SalesHistoryPeriod, today: string): DayRange => (period.preset ? presetDays(period.preset, today) : period);

/** Columns a narrow screen drops (the CSV keeps them all). */
/** B4: no sideways scroll at 1280 with the sidebar open: the lesser figures wait for a wider screen. */
const WIDE = "hidden 2xl:table-cell";
const MEDIUM = "hidden xl:table-cell";

/**
 * Till reports (main-app F8): sales by cashier, by register and by branch,
 * money in by tender, and the drawers opened in the period with how their
 * counts came out. The server scopes it (lib/pos/pos-reports.ts).
 */
export function POSReports({ initialSearch = "" }: { initialSearch?: string } = {}) {
  const t = useTranslations("pos.reports");
  const tSessions = useTranslations("sales.sessions");
  const tCommon = useTranslations("common");
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const format = useFormatter();
  const tenderName = useTenderLabel();
  // G8: the view is the URL's (the page hands it over, so the first render matches the server's).
  const [query, setQuery] = React.useState<SalesHistoryQuery>(() => parseSalesHistoryQuery(new URLSearchParams(initialSearch)));
  const { period, locationId, registerId, cashierId } = query;
  const [report, setReport] = React.useState<POSReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [reloadKey, setReloadKey] = React.useState(0);
  const fp = useCurrencyFormatter(report?.currency);
  // The business's day once the server has said it (its timezone, not this device's).
  const today = report?.today ?? localDateToDay(new Date());

  React.useEffect(() => {
    const controller = new AbortController();
    // Business days: the server cuts them at the business timezone's midnight, as the reports hub does.
    fetch(`/api/pos/reports?${salesHistoryApiSearch(query).toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error(json?.message || t("loadFailed"));
        setReport(json.data as POSReport);
        setError(null);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("loadFailed"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, reloadKey, t]);

  // Back and Forward walk the views the address bar has held.
  React.useEffect(() => {
    const onPop = () => {
      setLoading(true);
      setQuery(parseSalesHistoryQuery(new URLSearchParams(window.location.search)));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** A new view, written to the address bar (one history step each); none reloads this one. */
  const reload = (next?: Partial<SalesHistoryQuery>) => {
    setLoading(true);
    if (!next) {
      setReloadKey((key) => key + 1);
      return;
    }
    const merged = { ...query, ...next };
    setQuery(merged);
    const search = salesHistorySearch(merged).toString();
    window.history.pushState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
  };

  // G13: the server writes the file (BOM, formula-safe names, PDF, the reader's language) and records it,
  // offered as every list's Export menu offers its file.
  const exportParams = React.useMemo(() => Object.fromEntries(salesHistoryApiSearch(query)), [query]);
  const exportAction = useReportExportAction("/api/pos/reports", exportParams);

  // A list's Date filter, with every shared period but "all": a report always has one.
  const datePicker = React.useMemo(() => {
    const config = periodPickerConfig(tSafe, locale, new Date(`${today}T12:00:00.000Z`));
    return { ...config, presets: config.presets.filter((preset) => preset.id !== "all") };
  }, [locale, today, tSafe]);
  const filters: DataTableFilter[] = [
    { id: "date", label: tSafe("sales.columns.date", "Date"), type: "date", inline: true, date: { locale, ...datePicker, maxDate: dayToLocalDate(today) } },
  ];
  if (report) {
    const select = (id: string, label: string, allLabel: string, rows: Array<{ id: string; name: string }>) =>
      filters.push({ id, label, type: "select", options: [{ label: allLabel, value: "all" }, ...rows.map((row) => ({ label: row.name, value: row.id }))] });
    if (report.branches.length > 1) select("location", t("branch"), t("allBranches"), report.branches);
    // G10: one register's or one cashier's figures.
    if (report.registers.length > 1 || registerId) select("register", t("registerFilter"), t("allRegisters"), report.registers);
    if (!report.ownOnly && (report.cashiers.length > 1 || cashierId)) select("cashier", t("cashierFilter"), t("allCashiers"), report.cashiers);
  }
  const filterValues = {
    date: period.preset ? PRESET_PERIOD[period.preset] : `${period.from}_${period.to}`,
    location: locationId || "all",
    register: registerId || "all",
    cashier: cashierId || "all",
  };
  // "Clear all filters" sends each filter's change at once: they go to the address bar as one view.
  const pending = React.useRef<Partial<SalesHistoryQuery> | null>(null);
  const changeFilter = (id: string, value: string) => {
    const chosen = value === "all" ? "" : value;
    let next: Partial<SalesHistoryQuery>;
    if (id === "date") {
      const picked = parseDayRange(value);
      const preset = SALES_HISTORY_PRESETS.find((key) => PRESET_PERIOD[key] === value);
      if (!picked && !preset) return;
      next = { period: picked ? { preset: null, ...picked } : { preset: preset! } };
    }
    // Another branch's register would show nothing, so a new branch lets the register go.
    else if (id === "location") next = { locationId: chosen, registerId: "" };
    else if (id === "register") next = { registerId: chosen };
    else if (id === "cashier") next = { cashierId: chosen };
    else return;
    if (!pending.current) {
      pending.current = {};
      queueMicrotask(() => {
        const merged = pending.current!;
        pending.current = null;
        reload(merged);
      });
    }
    Object.assign(pending.current, next);
  };

  // G9: the sales behind a row, over the days on screen.
  const salesHref = (row: { cashierId?: string; registerId?: string; locationId?: string }) =>
    salesListHref(report?.period ?? daysOf(period, today), query, row);
  // Every drawer of the days on screen, when the list below was cut.
  const sessionsHref = sessionsListHref(report?.period ?? daysOf(period, today), query);

  // The business's clock, as the period is: a drawer opened at 23:30 there is not "tomorrow" on a device abroad.
  const when = useDateTimeText(report?.timezone);

  // G11: how a figure moved from the same stretch just before; nothing when there was nothing before.
  const versus = (now: number, before: number) => {
    const change = changeOf(now, before);
    if (change === null) return "";
    return t("vsPrevious", { change: format.number(change, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }) });
  };
  const trendLabel = (key: string) =>
    key.length === 7
      ? format.dateTime(new Date(`${key}-01T00:00:00.000Z`), { month: "short", year: "numeric", timeZone: "UTC" })
      : format.dateTime(new Date(`${key}T00:00:00.000Z`), { month: "short", day: "numeric", timeZone: "UTC" });
  const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
  // The hour axis: one narrow bar an hour, so its label is the hour alone in two figures ("00", "02"), not "06:00" run into the next.
  const hourTick = (hour: number) => String(hour).padStart(2, "0");
  const compact = (value: number) => format.number(value, { notation: "compact", maximumFractionDigits: 1 });

  const tenderSum = (key: "amount" | "refunded" | "net") => (report?.byTender ?? []).reduce((total, row) => total + row[key], 0);

  /** A figure's column: set to the end, sorted by its value. */
  const figure = <T,>(id: string, header: string, value: (row: T) => number, cell: (row: T) => React.ReactNode, className?: string): ReportTableColumn<T> => ({
    id,
    header,
    numeric: true,
    sortValue: value,
    cell,
    className,
  });
  const money = <T,>(id: string, header: string, value: (row: T) => number, className?: string) => figure<T>(id, header, value, (row) => fp(value(row)), className);
  /** Money that is often nothing reads "—" then, as the CSV leaves it blank. */
  const moneyOrDash = <T,>(id: string, header: string, value: (row: T) => number, className?: string) =>
    figure<T>(id, header, value, (row) => (value(row) ? fp(value(row)) : "—"), className);
  const nameColumn = <T extends { id: string; name: string }>(unnamed: string, href?: (row: T) => string): ReportTableColumn<T> => ({
    id: "name",
    header: t("columns.name"),
    sortValue: (row) => row.name || unnamed,
    cell: (row) =>
      href && row.id ? (
        <Link href={href(row)} title={t("openSales")} className="block max-w-[14rem] truncate font-medium text-action-ink hover:underline">
          {row.name || unnamed}
        </Link>
      ) : (
        <div className="max-w-[14rem] truncate font-medium">{row.name || unnamed}</div>
      ),
  });

  const groupTable = (title: string, rows: POSReportRow[], unnamed: string, by: "cashierId" | "registerId" | "locationId") => (
    <section className="space-y-3">
      <h2 className="text-title-3 text-ink">{title}</h2>
      <ReportTable
        rows={rows}
        rowKey={(row) => row.id || "none"}
        emptyMessage={t("empty")}
        columns={[
          nameColumn<POSReportRow>(unnamed, (row) => salesHref({ [by]: row.id })),
          figure<POSReportRow>("sales", t("columns.sales"), (row) => row.sales, (row) => row.sales),
          figure<POSReportRow>("items", t("columns.items"), (row) => row.items, (row) => row.items, WIDE),
          money<POSReportRow>("gross", t("columns.gross"), (row) => row.gross),
          moneyOrDash<POSReportRow>("discount", t("columns.discounts"), (row) => row.discount, WIDE),
          moneyOrDash<POSReportRow>("refunds", t("columns.refunds"), (row) => row.refunds),
          figure<POSReportRow>("net", t("columns.net"), (row) => row.net, (row) => <span className="font-semibold">{fp(row.net)}</span>),
          money<POSReportRow>("tax", t("columns.tax"), (row) => row.tax, WIDE),
          money<POSReportRow>("collected", t("columns.collected"), (row) => row.collected, MEDIUM),
          figure<POSReportRow>(
            "due",
            t("columns.stillOwed"),
            (row) => row.due,
            (row) => (row.due ? <span className="text-status-warning-ink">{fp(row.due)}</span> : "—"),
            MEDIUM,
          ),
          money<POSReportRow>("average", t("columns.average"), (row) => row.average, WIDE),
        ]}
      />
    </section>
  );

  // G6: what each cashier and each counter took and paid back, whoever rang the sale up (G4).
  const moneyTable = (title: string, rows: POSReportMoneyRow[], unnamed: string) => (
    <section className="space-y-3">
      <h2 className="text-title-3 text-ink">{title}</h2>
      <ReportTable
        rows={rows}
        rowKey={(row) => row.id || "none"}
        emptyMessage={t("empty")}
        columns={[
          nameColumn<POSReportMoneyRow>(unnamed),
          money<POSReportMoneyRow>("cash", t("columns.cash"), (row) => row.cash),
          money<POSReportMoneyRow>("other", t("columns.otherTenders"), (row) => row.other),
          money<POSReportMoneyRow>("collected", t("columns.moneyIn"), (row) => row.collected, MEDIUM),
          moneyOrDash<POSReportMoneyRow>("refunded", t("columns.paidBack"), (row) => row.refunded, MEDIUM),
          figure<POSReportMoneyRow>("net", t("columns.net"), (row) => row.net, (row) => <span className="font-semibold">{fp(row.net)}</span>),
        ]}
      />
    </section>
  );

  type SessionRow = POSReportSession;
  const varianceClass = (variance: number | undefined) => cn("font-semibold", variance !== undefined && variance < 0 && "text-status-danger-ink", variance !== undefined && variance > 0 && "text-status-warning-ink");
  // The drawers' table is worded as Sales → Register sessions words the same drawers.
  const sessionColumns: ReportTableColumn<SessionRow>[] = [
    {
      id: "number",
      header: tSessions("columns.number"),
      sortValue: (row) => row.number,
      cell: (row) => (
        <Link href={`/sales/register-sessions/${row.id}`} className="font-mono text-small font-medium text-action-ink hover:underline">
          {row.number}
        </Link>
      ),
    },
    {
      id: "register",
      header: tSessions("columns.register"),
      sortValue: (row) => row.register,
      searchText: (row) => `${row.register} ${row.branch}`,
      cell: (row) => (
        <>
          <div className="max-w-[10rem] truncate">{row.register}</div>
          <div className="max-w-[10rem] truncate text-caption text-ink-3">{row.branch}</div>
        </>
      ),
    },
    {
      id: "opened",
      header: tSessions("columns.opened"),
      sortValue: (row) => row.openedAt,
      searchText: (row) => row.openedBy ?? "",
      cell: (row) => (
        <>
          <div className="text-caption">{when(row.openedAt)}</div>
          <div className="max-w-[10rem] truncate text-caption text-ink-3">{row.openedBy}</div>
        </>
      ),
    },
    {
      id: "closed",
      header: tSessions("columns.closed"),
      sortValue: (row) => row.closedAt ?? null,
      searchText: (row) => row.closedBy ?? "",
      cell: (row) =>
        row.status === "open" ? (
          <SessionStatusBadge status="open" />
        ) : (
          <>
            <div className="text-caption">{when(row.closedAt)}</div>
            <div className="max-w-[10rem] truncate text-caption text-ink-3">{row.closedBy}</div>
          </>
        ),
    },
    money<SessionRow>("float", t("columns.float"), (row) => row.openingFloat, MEDIUM),
    figure<SessionRow>("sales", tSessions("columns.sales"), (row) => row.salesCount, (row) => row.salesCount, MEDIUM),
    moneyOrDash<SessionRow>("cashIn", t("columns.cashIn"), (row) => row.cashIn, WIDE),
    moneyOrDash<SessionRow>("cashOut", t("columns.cashOut"), (row) => row.cashOut, WIDE),
    money<SessionRow>("expected", tSessions("columns.expectedCash"), (row) => row.expectedCash),
    {
      id: "counted",
      header: tSessions("columns.counted"),
      numeric: true,
      sortValue: (row) => row.countedCash ?? null,
      cell: (row) => (row.countedCash === undefined ? "—" : fp(row.countedCash)),
    },
    {
      id: "variance",
      header: tSessions("columns.variance"),
      numeric: true,
      sortValue: (row) => row.variance ?? null,
      cell: (row) => (
        <>
          <span className={varianceClass(row.variance)}>{row.variance === undefined ? "—" : fp(row.variance)}</span>
          {row.otherVariance !== undefined ? <div className="text-caption text-ink-3">{t("otherVariance", { amount: fp(row.otherVariance) })}</div> : null}
        </>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        secondary={[
          <Button key="refresh" type="button" variant="outline" onClick={() => reload()}>
            <RefreshCw className={cn("me-1.5 size-4", loading && "animate-spin")} aria-hidden />
            {t("refresh")}
          </Button>,
        ]}
      />
      {/* The period's button, the Filter menu (branch, register, cashier) and the Export menu: one row above everything. */}
      <div className="overflow-hidden rounded-card border border-border bg-card">
        <DataTableToolbar
          className="border-b-0 [&>div]:border-t-0"
          filters={filters}
          filterValues={filterValues}
          onFilterChange={changeFilter}
          toolbarActions={report && !error ? [exportAction] : []}
          toolbarLayout="stacked"
          toolbarDensity="compact"
          filtersVariant="dropdown"
          appearance="commerce"
          showToolbarSortButton={false}
        />
      </div>

      <div className="space-y-1 text-caption text-ink-3">
        {/* G12: this is the period's summary; one sale is found in All sales. */}
        <p>
          {t("singleSalesHint")}{" "}
          <Link href="/sales" className="font-medium text-action-ink hover:underline">
            {t("allSalesLink")}
          </Link>
        </p>
        <p>{t("basis")}</p>
      </div>
      {/* G14: a cashier with `reports.sales_own` sees their own figures, and is told so. */}
      {report?.ownOnly ? (
        <WarningBanner tone="info">{t("ownOnly")}</WarningBanner>
      ) : null}

      {error ? (
        // The last figures are another period's: they are hidden until this one loads (G15).
        <WarningBanner
          tone="danger"
          action={
            <Button type="button" variant="secondary" size="sm" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={cn("me-1.5 h-4 w-4", loading && "animate-spin")} />
              {tCommon("tryAgain")}
            </Button>
          }
        >
          {error}
        </WarningBanner>
      ) : !report ? (
        <Skeleton className="h-20 w-full rounded-card" />
      ) : (
        <div className={cn("space-y-6 transition-opacity", loading && "opacity-60")}>
          <StatStrip>
            {(
              [
                [t("stats.sales"), String(report.totals.sales), [t("stats.items", { count: report.totals.items }), versus(report.totals.sales, report.previous.sales)]],
                [
                  t("stats.gross"),
                  fp(report.totals.gross),
                  [report.totals.discount ? t("stats.discounts", { amount: fp(report.totals.discount) }) : "", t("stats.tax", { amount: fp(report.totals.tax) })],
                ],
                [t("stats.net"), fp(report.totals.net), [t("stats.refunds", { amount: fp(report.totals.refunds) }), versus(report.totals.net, report.previous.net)]],
                [t("stats.collected"), fp(report.totals.collected), [report.totals.due > 0 ? t("stats.due", { amount: fp(report.totals.due) }) : ""]],
                [t("stats.average"), fp(report.totals.average), [versus(report.totals.average, report.previous.average)]],
              ] as Array<[string, string, string[]]>
            ).map(([label, value, hints], index) => (
              <StatStripCell key={label} label={label} value={value} hint={hints.filter(Boolean)} strong={index === 3} />
            ))}
          </StatStrip>

          {/* G11: how the period ran, beside the stretch before it, and when in the day the sales came. */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t(report.trend.unit === "month" ? "trendByMonth" : "trendByDay")}</CardTitle>
              </CardHeader>
              {/* 24px between the card title and the plot: the top axis figure sits half a line above it. */}
              <CardContent className="pt-6">
                <ReportChart
                  data={report.trend.rows.map((row) => ({ label: trendLabel(row.key), net: row.net, previousNet: row.previousNet }))}
                  series={[
                    { key: "net", label: t("thisPeriod") },
                    { key: "previousNet", label: t("previousPeriod") },
                  ]}
                  formatValue={fp}
                  compact={compact}
                />
                <details className="mt-3 text-small">
                  <summary className="cursor-pointer text-caption text-ink-3">{t("showTable")}</summary>
                  <div className="mt-2">
                    <ReportTable
                      rows={report.trend.rows}
                      rowKey={(row) => row.key}
                      emptyMessage={t("empty")}
                      searchFrom={Number.POSITIVE_INFINITY}
                      columns={[
                        { id: "key", header: t(report.trend.unit === "month" ? "columns.month" : "columns.day"), sortValue: (row) => row.key, cell: (row) => trendLabel(row.key) },
                        figure<(typeof report.trend.rows)[number]>("sales", t("columns.sales"), (row) => row.sales, (row) => row.sales),
                        money<(typeof report.trend.rows)[number]>("net", t("thisPeriod"), (row) => row.net),
                        figure<(typeof report.trend.rows)[number]>(
                          "previousNet",
                          t("previousPeriod"),
                          (row) => row.previousNet,
                          (row) => <span className="text-ink-3">{row.previousKey ? `${fp(row.previousNet)} · ${trendLabel(row.previousKey)}` : "—"}</span>,
                        ),
                      ]}
                    />
                  </div>
                </details>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{t("byHour")}</CardTitle>
              </CardHeader>
              <CardContent className="pt-6">
                <ReportChart
                  data={report.byHour.map((row) => ({ label: hourTick(row.hour), net: row.net }))}
                  series={[{ key: "net", label: t("columns.net") }]}
                  formatValue={fp}
                  compact={compact}
                />
                <details className="mt-3 text-small">
                  <summary className="cursor-pointer text-caption text-ink-3">{t("showTable")}</summary>
                  <div className="mt-2">
                    <ReportTable
                      rows={report.byHour.filter((row) => row.sales || row.net)}
                      rowKey={(row) => String(row.hour)}
                      emptyMessage={t("empty")}
                      searchFrom={Number.POSITIVE_INFINITY}
                      columns={[
                        { id: "hour", header: t("columns.hour"), sortValue: (row) => row.hour, cell: (row) => hourLabel(row.hour) },
                        figure<(typeof report.byHour)[number]>("sales", t("columns.sales"), (row) => row.sales, (row) => row.sales),
                        money<(typeof report.byHour)[number]>("net", t("columns.net"), (row) => row.net),
                      ]}
                    />
                  </div>
                </details>
              </CardContent>
            </Card>
          </div>

          {groupTable(t("byCashier"), report.byCashier, t("unknownCashier"), "cashierId")}
          {groupTable(t("byRegister"), report.byRegister, t("noRegister"), "registerId")}
          {report.byBranch.length > 1 ? groupTable(t("byBranch"), report.byBranch, t("noRegister"), "locationId") : null}

          <section className="space-y-3">
            <h2 className="text-title-3 text-ink">{t("byTender")}</h2>
            {report.byTender.length === 0 ? (
              <p className="text-small text-ink-3">{t("empty")}</p>
            ) : (
              <StatStrip>
                {report.byTender.map((row) => (
                  <StatStripCell
                    key={row.method}
                    label={tenderName(row.method)}
                    value={fp(row.amount)}
                    hint={[t("payments", { count: row.count }), row.refunded > 0 ? t("refundedOut", { amount: fp(row.refunded) }) : "", row.refunded > 0 ? t("tenderNet", { amount: fp(row.net) }) : ""].filter(Boolean)}
                  />
                ))}
                {report.byTender.length > 1 ? (
                  <StatStripCell
                    label={t("tenderTotal")}
                    value={fp(tenderSum("amount"))}
                    strong
                    hint={tenderSum("refunded") > 0 ? [t("refundedOut", { amount: fp(tenderSum("refunded")) }), t("tenderNet", { amount: fp(tenderSum("net")) })] : undefined}
                  />
                ) : null}
              </StatStrip>
            )}
          </section>

          <div className="space-y-2">
            <p className="text-caption text-ink-3">{t("moneyBasis")}</p>
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              {moneyTable(t("moneyByCashier"), report.moneyByCashier, t("unknownCashier"))}
              {moneyTable(t("moneyByRegister"), report.moneyByRegister, t("noRegister"))}
            </div>
          </div>

          <section className="space-y-3">
            <h2 className="text-title-3 text-ink">{t("sessions")}</h2>
            <ReportTable
              rows={report.sessions}
              rowKey={(row) => row.id}
              emptyMessage={t("noSessions")}
              columns={sessionColumns}
              // G7: every drawer of the period, not only those listed; expected, counted and variance from the closed ones.
              totals={{
                number: t("sessionTotals", { closed: report.sessionTotals.closed, open: report.sessionTotals.open }),
                float: fp(report.sessionTotals.openingFloat),
                sales: report.sessionTotals.salesCount,
                cashIn: fp(report.sessionTotals.cashIn),
                cashOut: fp(report.sessionTotals.cashOut),
                expected: fp(report.sessionTotals.expectedCash),
                counted: fp(report.sessionTotals.countedCash),
                variance: <span className={varianceClass(report.sessionTotals.variance)}>{fp(report.sessionTotals.variance)}</span>,
              }}
            />
            {report.sessionsTotal > report.sessions.length ? (
              <p className="text-caption text-ink-3">
                {t("sessionsCut", { shown: report.sessions.length, total: report.sessionsTotal })}{" "}
                <Link href={sessionsHref} className="font-medium text-action-ink hover:underline">
                  {t("allSessionsLink")}
                </Link>
              </p>
            ) : null}
            {/* Shift R1 (G3): cash sold without a shift is in no drawer above, so it is named here. */}
            {report.outsideDrawers.salesCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink">
                <span>{t("outsideDrawers", { count: report.outsideDrawers.salesCount })}</span>
                <span className="font-semibold tabular-nums">{fp(report.outsideDrawers.cash)}</span>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
