"use client";

import dynamic from "next/dynamic";
import { useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import Link from "@/components/language/link";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Card, CardContent } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Skeleton } from "@/components/ui/skeleton";
import { PeriodPicker, type DayPreset } from "@/components/common/period-picker";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { cn } from "@/lib/utils";
import { formatDay } from "@/lib/exports/report-html";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import type { FiscalYearStart } from "@/lib/accounting/statements/statement-period";
import { familyOf, optionValue, reportTextKey, type ReportEntry, type ReportFamily, type ReportFamilyMember, type ReportGroup } from "@/lib/reports/report-catalog";
import { wordsOf } from "@/lib/reports/report-format";
import { periodParams, REPORT_PRESETS, reportPresetPeriod } from "@/lib/reports/report-period";
import { columnLabelKey, type ReportCell, type ReportColumn, type ReportResult, type ReportRow } from "@/lib/reports/report-types";
import { useRowCurrencyFormatter } from "@/providers/currency-provider";
import { ReportExportMenu, useReportExportAction } from "@/components/reports/report-export-action";
import { ReportRangeChoice } from "@/components/reports/report-range-choice";
import { ReportPartyPicker } from "@/components/reports/report-party-picker";
import { ReportTable, type ReportTableColumn } from "@/components/reports/report-table";
import { useReportText } from "@/components/reports/use-report-text";
import { ReportScheduleDialog } from "@/components/reports/report-schedule-dialog";

const ReportChart = dynamic(() => import("@/components/reports/report-chart").then((module) => module.ReportChart), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full" />,
});

const NUMERIC = new Set(["money", "number", "percent"]);

/**
 * Rows a page of the table shows; the screen holds up to SCREEN_MAX_ROWS, the files every row.
 * The view is keyed by its URL, so a new period or branch starts the table again from its first page.
 */
const PAGE_SIZE = 50;

/**
 * One report on its group's page: the group's other reports as tabs (a
 * family as one tab, its member picked by its choice; a linked page last),
 * the period picker, the branch and the report's own options, CSV and PDF of
 * exactly what is shown, a chart where the report has one, the table with
 * its totals line, and the notes that say what the figures are.
 */
export function ReportView({
  group,
  entry,
  reports,
  links = [],
  words,
  result,
  locations,
  today,
  fiscalYearStart,
  timezone,
}: {
  group: ReportGroup;
  entry: ReportEntry;
  /** The group's reports this person may read (the tabs). */
  reports: ReportEntry[];
  /** Pages elsewhere shown as the group's last tabs (`nav.<key>` names them). */
  links?: Array<{ key: string; href: string }>;
  /** Posmic D-847: a business type's own words for the shared reports (a hotel's: lib/reports/hotel-report-words.ts). */
  words?: Readonly<Record<string, string>>;
  result: ReportResult;
  locations: Array<{ _id: string; name: string }>;
  today: string;
  fiscalYearStart: FiscalYearStart;
  timezone: string;
}) {
  const { t, locale } = useReportText(words);
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const inCurrency = useRowCurrencyFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const numbers = useMemo(() => new Intl.NumberFormat(`${locale}-u-nu-latn`, { maximumFractionDigits: 3 }), [locale]);
  const compact = useMemo(() => new Intl.NumberFormat(`${locale}-u-nu-latn`, { notation: "compact", maximumFractionDigits: 1 }), [locale]);
  const cellContext = useMemo(() => ({ locale, timezone, t }), [locale, timezone, t]);

  const setParam = (key: string, value: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    router.push(`${pathname}?${params.toString()}`);
  };

  const show = (column: ReportColumn, value: ReportCell, row: Pick<ReportRow, "translate" | "values" | "currency">) => {
    const words = wordsOf(column, row, value, cellContext);
    if (words === null || words === undefined || words === "") return column.kind === "money" ? "—" : "";
    if (typeof words === "string") return column.kind === "day" && /^\d{4}-\d{2}-\d{2}$/.test(words) ? formatDay(words, locale) : words;
    // A row in another currency (a gift card keeps its own) reads in that one, never the report's.
    if (column.kind === "money" && row.currency && row.currency !== result.currency) {
      return words < 0 ? `(${inCurrency(-words, row.currency)})` : inCurrency(words, row.currency);
    }
    if (column.kind === "money") return money(words);
    if (column.kind === "percent") return `${words.toFixed(2)}%`;
    return numbers.format(words);
  };

  // The export repeats the URL's period, branch, party and options: the file holds what the screen shows.
  const exportQuery: Record<string, string> = {
    ...(result.period ? periodParams(result.period) : {}),
    ...(entry.asOf && result.asOf < today ? { asOf: result.asOf } : {}),
    ...(result.locationId ? { location: result.locationId } : {}),
    ...(result.party ? { party: result.party.id } : {}),
    ...Object.fromEntries((entry.options ?? []).map((option) => [option.key, searchParams.get(option.key) ?? option.fallback])),
  };

  const tabHref = (key: string, option?: ReportFamilyMember["option"]) => {
    const params = new URLSearchParams();
    for (const name of ["period", "from", "to", "asOf", "location"]) {
      const value = searchParams.get(name);
      if (value) params.set(name, value);
    }
    params.set("report", key);
    if (option) params.set(option.key, option.value);
    return `/reports/${group}?${params.toString()}`;
  };

  // A family's members this person may read: one tab, and the choices of its select.
  const readableOf = (of: ReportFamily) => of.members.filter((member) => reports.some((report) => report.key === member.key));
  const family = familyOf(entry.key);
  const choices = family ? readableOf(family) : [];
  // The member on screen: this report and, where a member stands for one of its option's values, that value.
  const chosen = choices.findIndex((member) => {
    if (member.key !== entry.key) return false;
    const option = member.option && entry.options?.find((own) => own.key === member.option!.key);
    return !option || optionValue(option, searchParams.get(option.key)) === member.option!.value;
  });
  const chosenOption = chosen >= 0 ? choices[chosen]!.option?.key : undefined;
  const tabs = [
    ...reports.flatMap((report) => {
      const of = familyOf(report.key);
      const members = of ? readableOf(of) : [];
      if (!of || members.length < 2) {
        return [{ key: report.key, href: tabHref(report.key), label: t(`reports.list.${reportTextKey(report.key)}.title`), current: report.key === entry.key }];
      }
      if (report.key !== members[0]!.key) return [];
      return [{ key: of.key, href: tabHref(members[0]!.key, members[0]!.option), label: t(of.label), current: of === family }];
    }),
    // A page elsewhere that belongs here (the till report on the registers page).
    ...links.map((link) => ({ key: link.key, href: link.href, label: t(`nav.${link.key}`), current: false })),
  ];

  const chart =
    entry.chart && result.rows.length > 1
      ? {
          series: entry.chart.y.map((key) => ({ key, label: t(columnLabelKey(result.columns.find((column) => column.key === key) ?? { key, kind: "money" })) })),
          data: result.rows.map((row) => {
            const x = result.columns.find((column) => column.key === entry.chart!.x)!;
            return {
              label: String(show(x, row.cells[x.key] ?? null, row)),
              ...Object.fromEntries(entry.chart!.y.map((key) => [key, typeof row.cells[key] === "number" ? (row.cells[key] as number) : 0])),
            };
          }),
        }
      : null;

  const title = t(`reports.list.${reportTextKey(entry.key)}.title`);
  const first = result.columns[0]?.key;

  // The bar every list has: the period on its own button (the hub's periods, the fiscal ones among
  // them), the branch and the report's options in the Filter menu, the file in the Export menu.
  const periodInBar = Boolean(entry.period && result.period);
  const defaultPeriod = entry.defaultPeriod ?? "last_7_days";
  const exportAction = useReportExportAction(`/api/reports/${entry.key}`, exportQuery);
  const options = (entry.options ?? []).filter((option) => option.key !== chosenOption);
  const periodPresets: DayPreset[] = REPORT_PRESETS.map((key) => {
    const days = reportPresetPeriod(key, today, fiscalYearStart);
    return { id: key, label: t(`reports.presets.${key}`), from: days.from, to: days.to };
  });
  const branchChoices = entry.location && locations.length > 1 ? [{ value: "all", label: t("reports.ui.allBranches") }, ...locations.map((location) => ({ value: location._id, label: location.name }))] : null;
  // "Clear all filters" sends each filter's change at once: they reach the URL as one step.
  const pending = useRef<Record<string, string | null> | null>(null);
  const setParams = (next: Record<string, string | null>) => {
    if (!pending.current) {
      pending.current = {};
      queueMicrotask(() => {
        const changes = pending.current!;
        pending.current = null;
        const params = new URLSearchParams(searchParams.toString());
        for (const [key, value] of Object.entries(changes)) {
          if (value) params.set(key, value);
          else params.delete(key);
        }
        router.push(`${pathname}?${params.toString()}`);
      });
    }
    Object.assign(pending.current, next);
  };
  // A choice of the toolbar as the URL's params: a period (a named one or two days), the branch, one of the report's options.
  const choosePeriod = (id: string) => setParams({ period: id === defaultPeriod ? null : id, from: null, to: null });
  const chooseBranch = (location: string) => setParams({ location: location === "all" ? null : location });
  const chooseOption = (option: (typeof options)[number], value: string) => setParams({ [option.key]: value === "all" || value === option.fallback ? null : value });
  const periodDays = result.period ? { from: result.period.from, to: result.period.to } : null;

  return (
    <PageShell data-testid={`report-${entry.key}`}>
      <PageHeader
        title={title}
        description={result.party ? t("reports.ui.party", { name: result.party.name }) : t(`reports.list.${reportTextKey(entry.key)}.description`)}
      >
        {tabs.length > 1 ? (
          <nav className="-mx-1 flex flex-wrap border-b border-border px-1" aria-label={t("reports.ui.otherReports")} data-testid="report-tabs">
            {tabs.map((tab) => (
              <Link
                key={tab.key}
                href={tab.href}
                aria-current={tab.current ? "page" : undefined}
                className={cn(
                  "-mb-px max-w-full border-b-2 px-3 py-2.5 text-body font-medium transition-colors",
                  tab.current ? "border-action text-foreground" : "border-transparent text-ink-2 hover:text-foreground",
                )}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
        ) : null}
      </PageHeader>

      <div className="space-y-4">
          {/* One toolbar row, no card (B11): the family's "by", the period (or the as-of day), the branch, the report's options and the party,
              each applied the moment it is chosen; Send regularly and Export at the end. */}
          <ReportToolbar label={t("reports.ui.otherReports")}>
            {family && choices.length > 1 ? (
              <ReportChoice
                label={t(`reports.ui.options.${family.choice}.label`)}
                value={String(Math.max(chosen, 0))}
                options={choices.map((member, index) => ({ value: String(index), label: t(`reports.ui.options.${family.choice}.${member.by}`) }))}
                onChange={(index) => {
                  const member = choices[Number(index)]!;
                  router.push(tabHref(member.key, member.option));
                }}
              />
            ) : null}
            {periodInBar && periodDays ? (
              <PeriodPicker
                presets={periodPresets}
                activePresetId={result.period!.key === "custom" ? undefined : result.period!.key}
                value={periodDays}
                today={today}
                align="start"
                onSelectPreset={(preset) => choosePeriod(preset.id)}
                onApplyRange={(range) => setParams({ period: null, from: range.from, to: range.to })}
              />
            ) : entry.asOf ? (
              <DateField
                id="report-as-of"
                aria-label={t("reports.ui.asOfLabel")}
                value={result.asOf}
                disableAfter={dayToLocalDate(today)}
                yearPicker
                className="h-8 w-44"
                onChange={(day) => setParam("asOf", day && day < today ? day : null)}
              />
            ) : (
              <p className="text-small text-ink-2">{t("reports.ui.asOf", { day: formatDay(result.asOf, locale) })}</p>
            )}
            {branchChoices ? <ReportChoice label={t("reports.ui.branch")} value={result.locationId ?? "all"} options={branchChoices} onChange={chooseBranch} /> : null}
            {options.map((option) =>
              option.kind === "range" ? (
                <ReportRangeChoice
                  key={option.key}
                  label={t(`reports.ui.options.${option.key}.label`)}
                  value={optionValue(option, searchParams.get(option.key))}
                  fallback={option.fallback}
                  minLabel={t(`reports.ui.options.${option.key}.min`)}
                  maxLabel={t(`reports.ui.options.${option.key}.max`)}
                  applyLabel={tSafe("common.apply", "Apply")}
                  clearLabel={tSafe("common.clear", "Clear")}
                  onChange={(value) => chooseOption(option, value)}
                />
              ) : (
                <ReportChoice
                  key={option.key}
                  label={t(`reports.ui.options.${option.key}.label`)}
                  value={optionValue(option, searchParams.get(option.key))}
                  options={option.values.map((value) => ({
                    value,
                    label: option.key === "days" ? t("reports.ui.options.days.value", { days: value }) : t(`reports.ui.options.${option.key}.${value}`),
                  }))}
                  onChange={(value) => chooseOption(option, value)}
                />
              ),
            )}
            {entry.party ? <ReportPartyPicker kind={entry.party} t={t} onPick={(id) => setParam("party", id)} /> : null}
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <ReportScheduleDialog entry={entry} filters={exportQuery} />
              <ReportExportMenu action={exportAction} />
            </div>
          </ReportToolbar>

          {chart ? (
            <Card data-testid="report-chart-frame">
              <CardContent>
                <ReportChart
                  data={chart.data}
                  series={chart.series}
                  formatValue={(value) => money(value)}
                  compact={(value) => compact.format(value)}
                  emptyLabel={t("reports.ui.noRows")}
                />
              </CardContent>
            </Card>
          ) : null}

          {/* R12: the rows on screen can be searched, sorted by a column and read a page at a time. */}
          <ReportTable
            rows={result.rows}
            columns={[
              ...result.columns.map(
              (column): ReportTableColumn<ReportRow> => ({
                id: column.key,
                header: t(columnLabelKey(column)),
                numeric: NUMERIC.has(column.kind),
                sortValue: (row) => row.cells[column.key] ?? null,
                searchText: (row) => String(show(column, row.cells[column.key] ?? null, row)),
                cell: (row) => {
                  const text = show(column, row.cells[column.key] ?? null, row);
                  return column.key === first && row.href ? (
                    <Link href={row.href} className="font-medium hover:underline">
                      {text}
                    </Link>
                  ) : (
                    text
                  );
                },
              }),
              ),
              // What a row offers to do (a batch: send it back to its supplier), on screen only.
              ...(result.rows.some((row) => row.actions?.length)
                ? [
                    {
                      id: "__actions",
                      header: t("reports.ui.actions"),
                      cell: (row: ReportRow) =>
                        (row.actions ?? []).map((action) => (
                          <Link key={action.key} href={action.href} className="me-3 text-sm font-medium text-action-ink hover:underline" data-testid={`report-action-${action.key}`}>
                            {t(`reports.actions.${action.key}`)}
                          </Link>
                        )),
                    } satisfies ReportTableColumn<ReportRow>,
                  ]
                : []),
            ]}
            rowKey={(_, index) => String(index)}
            rowClassName={(row) => cn(row.style === "muted" && "text-muted-foreground", row.style === "warning" && "bg-status-warning-soft/60")}
            totals={
              result.totals
                ? Object.fromEntries(result.columns.filter((column) => column.key !== first && column.key in result.totals!).map((column) => [column.key, show(column, result.totals![column.key] ?? null, {})]))
                : undefined
            }
            emptyMessage={result.notes.find((note) => note.key.startsWith("reports.notes.pick")) ? t(result.notes[0]!.key) : t("reports.ui.noRows")}
            pageSize={PAGE_SIZE}
          />

          <div className="space-y-1 text-caption text-ink-3">
            {result.totalRows > result.rows.length ? <p>{t("reports.ui.showingRows", { shown: result.rows.length, total: result.totalRows })}</p> : null}
            {result.scoped ? <p>{t("reports.ui.scoped")}</p> : null}
            {result.rows.length > 0 ? result.notes.map((note) => <p key={note.key}>{t(note.key, note.values)}</p>) : null}
          </div>
      </div>
    </PageShell>
  );
}
