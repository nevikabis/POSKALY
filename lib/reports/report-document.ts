import { formatDay } from "@/lib/exports/report-html";
import type { ExportCellKind, ExportColumn, ExportRow, ReportDocument } from "@/lib/exports/report-document";
import { reportTextKey } from "@/lib/reports/report-catalog";
import { wordsOf, type CellContext } from "@/lib/reports/report-format";
import { columnLabelKey, type ReportCellKind, type ReportResult } from "@/lib/reports/report-types";

/**
 * A report's result laid out as G3's ReportDocument, the one shape its CSV
 * writer and PDF renderer read. Built from the very result the screen shows,
 * so a file cannot disagree with it. Runtime-free.
 */

export interface ReportDocumentContext extends CellContext {
  direction?: "ltr" | "rtl";
  businessName: string;
  branchName: string | null;
  /** "12 Oct 2026, 14:05", in the business timezone. */
  generatedAt: string;
}

const EXPORT_KIND: Record<ReportCellKind, ExportCellKind> = {
  text: "text",
  money: "money",
  number: "number",
  percent: "percent",
  day: "day",
  month: "text",
  hour: "text",
  datetime: "text",
};

export function reportToDocument(result: ReportResult, ctx: ReportDocumentContext): ReportDocument {
  const { t } = ctx;
  const title = t(`reports.list.${reportTextKey(result.report)}.title`);
  const columns: ExportColumn[] = result.columns.map((column) => ({ key: column.key, label: t(columnLabelKey(column)), kind: EXPORT_KIND[column.kind] }));
  const rows: ExportRow[] = result.rows.map((row) => ({
    cells: Object.fromEntries(result.columns.map((column) => [column.key, wordsOf(column, row, row.cells[column.key] ?? null, ctx)])),
    ...(row.currency && row.currency !== result.currency ? { currency: row.currency } : {}),
  }));
  if (result.totals) {
    const first = result.columns[0]!.key;
    rows.push({ cells: { ...result.totals, [first]: t("reports.ui.totals") }, style: "total" });
  }
  if (result.totalRows > result.rows.length) {
    rows.push({ cells: { [result.columns[0]!.key]: t("reports.ui.showingRows", { shown: result.rows.length, total: result.totalRows }) }, style: "note" });
  }
  const meta = [
    result.period
      ? { label: t("reports.ui.period"), value: t("reports.ui.periodRange", { from: formatDay(result.period.from, ctx.locale), to: formatDay(result.period.to, ctx.locale) }) }
      : { label: t("reports.ui.period"), value: t("reports.ui.asOf", { day: formatDay(result.asOf, ctx.locale) }) },
    ...(result.party ? [{ label: t(result.report === "customer-statement" ? "reports.columns.customer" : "reports.columns.supplier"), value: result.party.name }] : []),
    { label: t("reports.ui.branch"), value: ctx.branchName || t("reports.ui.allBranches") },
    { label: t("reports.ui.currency"), value: result.currency },
  ];
  const notes = [...result.notes.map((note) => t(note.key, note.values)), ...(result.scoped ? [t("reports.ui.scoped")] : [])];
  const span = result.period ? `${result.period.from}-${result.period.to}` : result.asOf;
  return {
    title,
    business: ctx.businessName,
    meta,
    currency: result.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [{ columns, rows, note: notes.join(" ") || undefined }],
    footer: t("reports.ui.generatedAt", { when: ctx.generatedAt }),
    filename: `${result.report}-${span}`,
  };
}
