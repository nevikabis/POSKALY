"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { PeriodPicker, type DayPreset } from "@/components/common/period-picker";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { useMoney } from "@/components/accounting/accounting-ui";
import { formatDay, formatMonth } from "@/lib/exports/report-html";
import {
  MAX_MONTH_COLUMNS,
  presetPeriod,
  STATEMENT_PRESETS,
  type FiscalYearStart,
  type StatementPeriodKey,
  type StatementPreset,
  type StatementView,
} from "@/lib/accounting/statements/statement-period";
import type { ColumnKey, StatementLine } from "@/lib/accounting/statements/statement-shapes";
import {
  layoutCells,
  layoutHeads,
  type LayoutHead,
  type StatementColumn,
  type StatementLayout,
} from "@/lib/accounting/statements/statement-columns";
import {
  accountLabel,
  equityMovementLabel,
  sourceLabel,
  subtypeLabel,
  textOf,
  type StatementTextKey,
} from "@/lib/accounting/statements/statement-text";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { printHtmlOf, printInBrowser } from "@/lib/exports/print-in-browser";
import { TableCell, TableHead, TableRow } from "@/components/ui/table";

/**
 * What every statement screen shares: its words (statement-text.ts, the
 * same the exported files use), the period and branch toolbar, the CSV and
 * PDF buttons, and the account rows.
 */

export function useStatementText() {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  return useMemo(
    () => ({
      locale,
      text: (key: StatementTextKey, values?: Record<string, string | number>) => textOf(tSafe, key, values),
      account: (account: { name: string; systemKey?: SystemAccountKey | null }) => accountLabel(tSafe, account),
      equityMovement: (account: { name: string; systemKey?: SystemAccountKey | null }) => equityMovementLabel(tSafe, account),
      subtype: (subtype: string) => subtypeLabel(tSafe, subtype),
      source: (kind: string) => sourceLabel(tSafe, kind),
      day: (day: string) => formatDay(day, locale),
      range: (from: string, to: string) => `${formatDay(from, locale)} – ${formatDay(to, locale)}`,
    }),
    [tSafe, locale],
  );
}

/** A percent as the screens print it. */
export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

export interface ToolbarValue {
  period: StatementPeriodKey;
  from: string;
  to: string;
  location: string;
  /** The columns, for a statement that offers a choice. */
  view?: StatementView;
}

/** What a statement's presets are counted from: the business day now and the fiscal year start. */
export interface StatementClock {
  today: string;
  fiscalYearStart: FiscalYearStart;
}

/**
 * The period (a preset counted from the financial year, or two days), the
 * branch, and whatever switches the statement adds, all held in the URL, so
 * a figure can be linked to and a preset keeps meaning itself next month. A
 * period is shown as soon as it is picked, with the branch and switches as
 * they stand; "Show" sends a change to those.
 */
export function StatementToolbar({
  value,
  clock,
  locations,
  switches = [],
  views = [],
  extraParams = {},
  children,
}: {
  value: ToolbarValue;
  clock: StatementClock;
  locations: Array<{ _id: string; name: string }>;
  switches?: Array<{ key: string; label: string; checked: boolean }>;
  /** The columns the statement offers; picking one shows it at once, like a period. */
  views?: readonly StatementView[];
  /** Params the page keeps whatever the toolbar says (an account opened). */
  extraParams?: Record<string, string>;
  children?: ReactNode;
}) {
  const { text } = useStatementText();
  const router = useRouter();
  const pathname = usePathname();
  const [locationId, setLocationId] = useState(value.location);
  const [flags, setFlags] = useState(() => Object.fromEntries(switches.map((entry) => [entry.key, entry.checked])));

  const go = (period: Pick<ToolbarValue, "period" | "from" | "to">, view = value.view) => {
    const params = new URLSearchParams(extraParams);
    if (period.period === "custom") {
      params.set("from", period.from);
      params.set("to", period.to);
    } else {
      params.set("period", period.period);
    }
    if (locationId) params.set("location", locationId);
    if (view && view !== "total") params.set("view", view);
    for (const [key, on] of Object.entries(flags)) if (on) params.set(key, "1");
    router.push(`${pathname}?${params.toString()}`);
  };
  const wide = views.length > 0;

  const presets: DayPreset[] = STATEMENT_PRESETS.map((key) => {
    const { from, to } = presetPeriod(key, clock.today, clock.fiscalYearStart);
    return { id: key, label: text(`accounting.statements.presets.${key}`), from, to };
  });

  return (
    <ReportToolbar label={text("accounting.statements.period")}>
      <PeriodPicker
        presets={presets}
        activePresetId={value.period}
        value={value}
        today={clock.today}
        align="start"
        onSelectPreset={(preset) => go({ period: preset.id as StatementPreset, from: preset.from, to: preset.to })}
        onApplyRange={(range) => go({ period: "custom", ...range })}
      />
      {locations.length > 0 ? (
        <ReportChoice
          label={text("accounting.statements.branch")}
          value={locationId}
          options={[{ value: "", label: text("accounting.statements.allBranches") }, ...locations.map((location) => ({ value: location._id, label: location.name }))]}
          onChange={setLocationId}
        />
      ) : null}
      {wide ? (
        <ReportChoice
          label={text("accounting.statements.view")}
          value={value.view ?? "total"}
          options={views.map((view) => ({ value: view, label: text(`accounting.statements.views.${view}`) }))}
          onChange={(view) => go(value, view as StatementView)}
        />
      ) : null}
      {switches.map((entry) => (
        <label key={entry.key} className="flex items-center gap-2 ps-1 text-small">
          <Switch checked={Boolean(flags[entry.key])} onCheckedChange={(checked) => setFlags({ ...flags, [entry.key]: checked })} />
          {entry.label}
        </label>
      ))}
      {/* The branch and the switches are held until Show sends them; a period or a column view applies at once. */}
      <Button type="button" variant="outline" size="sm" onClick={() => go(value)} data-testid="statement-show">
        {text("accounting.statements.show")}
      </Button>
      {children}
    </ReportToolbar>
  );
}

/**
 * CSV and PDF of what the screen shows: the route that answers the screen's
 * JSON, asked for a file, in the reader's language. Fetched rather than
 * linked, so a server without Chrome says so instead of opening an error page.
 */
export function ExportButtons({ endpoint, params }: { endpoint: string; params: Record<string, string> }) {
  const { text } = useStatementText();
  const { busy, download } = useReportDownload(endpoint, params);
  return (
    <div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => download("csv")} data-testid="export-csv">
        <Download className="h-4 w-4" aria-hidden />
        {busy === "csv" ? text("accounting.statements.downloading") : text("accounting.statements.downloadCsv")}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => download("pdf")} data-testid="export-pdf">
        <FileText className="h-4 w-4" aria-hidden />
        {busy === "pdf" ? text("accounting.statements.downloading") : text("accounting.statements.downloadPdf")}
      </Button>
    </div>
  );
}

/** ExportButtons' download, for a screen that offers it another way (a list's export menu). */
export function useReportDownload(endpoint: string, params: Record<string, string>) {
  const { text, locale } = useStatementText();
  const [busy, setBusy] = useState<"csv" | "pdf" | null>(null);
  const download = useCallback(
    async (format: "csv" | "pdf") => {
      setBusy(format);
      try {
        const query = new URLSearchParams({ ...params, format, locale });
        const response = await fetch(`${endpoint}?${query.toString()}`, { credentials: "same-origin" });
        if (!response.ok) {
          // The API's refusal carries `code` at the top (lib/api/errors.ts handleApiError).
          const body = (await response.json().catch(() => null)) as { code?: string; error?: { code?: string } } | null;
          const pdfUnavailable = (body?.code ?? body?.error?.code) === "PDF_UNAVAILABLE";
          // No Chrome on the server: the reader's browser prints the page, its "Save as PDF" makes the file.
          const printHtml = pdfUnavailable ? printHtmlOf(body) : null;
          if (printHtml) {
            printInBrowser(printHtml);
            return;
          }
          toast.error(pdfUnavailable ? text("accounting.statements.pdfUnavailable") : text("accounting.statements.downloadFailed"));
          return;
        }
        const blob = await response.blob();
        const disposition = response.headers.get("Content-Disposition") ?? "";
        const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `report.${format}`;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } catch {
        toast.error(text("accounting.statements.downloadFailed"));
      } finally {
        setBusy(null);
      }
    },
    [endpoint, params, locale, text],
  );
  return { busy, download };
}

/** The query a screen's export repeats: the same period and branch it shows. */
export function exportParams(
  query: { period: StatementPeriodKey; from: string; to: string; location: string; view?: StatementView },
  extra: Record<string, string | boolean | undefined> = {},
) {
  const params: Record<string, string> = query.period === "custom" ? { from: query.from, to: query.to } : { period: query.period };
  if (query.location) params.location = query.location;
  if (query.view && query.view !== "total") params.view = query.view;
  for (const [key, value] of Object.entries(extra)) {
    if (value === true) params[key] = "1";
    else if (typeof value === "string" && value) params[key] = value;
  }
  return params;
}

/** One account row: code (under the name on a phone), the name indented under its parent, the amounts. */
export function AccountRow({
  line,
  amounts,
  ledgerHref,
}: {
  line: Pick<StatementLine, "accountId" | "code" | "name" | "systemKey" | "depth" | "isActive">;
  amounts: ReactNode[];
  ledgerHref?: string;
}) {
  const { text, account } = useStatementText();
  const name = account(line);
  return (
    <TableRow>
      <TableCell className="hidden w-[90px] font-mono text-xs sm:table-cell">{line.code}</TableCell>
      <TableCell style={line.depth ? { paddingInlineStart: `${1 + line.depth}rem` } : undefined}>
        <span className="block font-mono text-xs text-muted-foreground sm:hidden">{line.code}</span>
        {ledgerHref ? (
          <Link href={ledgerHref} className="hover:underline">
            {name}
          </Link>
        ) : (
          name
        )}
        {!line.isActive ? <span className="ms-2 text-xs text-muted-foreground">({text("accounting.statements.inactive")})</span> : null}
      </TableCell>
      {amounts.map((amount, index) => (
        <TableCell key={index} className="text-right tabular-nums">
          {amount}
        </TableCell>
      ))}
    </TableRow>
  );
}

/** A sum row (subtotal or total) across the table. */
export function SumRow({ label, amounts, strong = false }: { label: string; amounts: ReactNode[]; strong?: boolean }) {
  return (
    <TableRow className={strong ? "border-y-2 border-foreground/70 font-semibold" : "border-t font-medium"}>
      <TableCell className="hidden sm:table-cell" />
      <TableCell>{label}</TableCell>
      {amounts.map((amount, index) => (
        <TableCell key={index} className="text-right tabular-nums">
          {amount}
        </TableCell>
      ))}
    </TableRow>
  );
}

export function HeadingRow({ label, span }: { label: string; span: number }) {
  return (
    <TableRow className="bg-muted/50">
      <TableCell colSpan={span} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </TableCell>
    </TableRow>
  );
}

export function PartialNote({ partial, locationId }: { partial: boolean; locationId: string | null }) {
  const { text } = useStatementText();
  if (!partial) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {text("accounting.statements.partial", {
        scope: text(locationId ? "accounting.statements.partialBranch" : "accounting.statements.partialScope"),
      })}
    </p>
  );
}

/**
 * A layout's headings and cells (statement-columns.ts) as the screens print
 * them: a split's columns blank where nothing moved, a comparison's sides
 * headed by their period or day.
 */
export function useLayout(layout: StatementLayout, currency: string) {
  const { text, range, day } = useStatementText();
  const money = useMoney();
  const locale = useLocale();
  const heads: LayoutHead[] = layoutHeads(layout, {
    amount: text("accounting.statements.amount"),
    total: text("accounting.statements.total"),
    change: text("accounting.statements.change"),
    changePercent: text("accounting.statements.changePercent"),
    noBranch: text("accounting.statements.noBranch"),
    month: (month) => formatMonth(month, locale),
    side: (column: StatementColumn) =>
      column.from && column.to ? range(column.from, column.to) : `${text("accounting.statements.asOf")} ${day(column.to ?? "")}`,
  });
  const cells = (amount: number, byColumn?: Record<ColumnKey, number | undefined>): ReactNode[] =>
    layoutCells(layout, amount, byColumn, currency).map((cell) =>
      cell.kind === "percent" ? percent(cell.value) : money(cell.value ?? 0, { blankZero: cell.key.startsWith("c:") }),
    );
  return { heads, cells, split: layout.view !== "total" };
}

/** The headings of a layout's amount columns, right-aligned like the amounts. */
export function LayoutHeadCells({ heads }: { heads: LayoutHead[] }) {
  return (
    <>
      {heads.map((head) => (
        <TableHead key={head.key} className="whitespace-nowrap text-right">
          {head.label}
        </TableHead>
      ))}
    </>
  );
}

/** A month view asked for over too long a period reads as the total: says so. */
export function MonthsCappedNote({ layout }: { layout: StatementLayout }) {
  const { text } = useStatementText();
  if (!layout.monthsCapped) return null;
  return <p className="text-xs text-muted-foreground">{text("accounting.statements.monthsCapped", { count: MAX_MONTH_COLUMNS })}</p>;
}

export { useMoney };
