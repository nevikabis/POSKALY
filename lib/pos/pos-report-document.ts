import type { ExportColumn, ExportRow, ExportSection, ReportDocument } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";
import { formatInstant } from "@/lib/reports/report-format";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import type { POSReport, POSReportMoneyRow, POSReportRow } from "@/lib/pos/pos-reports";

/**
 * Sales History as a file (G13): the same report the screen shows, laid out
 * for the one CSV / PDF writer every report uses (lib/exports), so the file
 * gets what the screen's own CSV never had — a BOM for spreadsheets, names
 * that cannot run as formulas, a PDF, the reader's language and the
 * business's clock.
 */

/** A translator that takes the full key and its values (the hub's). */
export type DocumentText = (key: string, values?: Record<string, string | number>) => string;

export interface POSReportDocumentContext {
  t: DocumentText;
  locale: string;
  direction?: "ltr" | "rtl";
  businessName: string;
  generatedAt: string;
}

const KNOWN_TENDERS = TENDER_KINDS as readonly string[];

export function posReportToDocument(report: POSReport, ctx: POSReportDocumentContext): ReportDocument {
  const { t, locale } = ctx;
  const r = (key: string, values?: Record<string, string | number>) => t(`pos.reports.${key}`, values);
  const tender = (method: string) => (KNOWN_TENDERS.includes(method) ? t(`pos.tenders.${method}`) : method);
  const when = (iso?: string) => (iso ? formatInstant(iso, locale, report.timezone) : "");
  const nameOf = (list: Array<{ id: string; name: string }>, id: string) => list.find((row) => row.id === id)?.name ?? "";

  const salesColumns: ExportColumn[] = [
    { key: "sales", label: r("columns.sales"), kind: "number" },
    { key: "items", label: r("columns.items"), kind: "number" },
    { key: "gross", label: r("columns.gross"), kind: "money" },
    { key: "discount", label: r("columns.discounts"), kind: "money" },
    { key: "refunds", label: r("columns.refunds"), kind: "money" },
    { key: "net", label: r("columns.net"), kind: "money" },
    { key: "tax", label: r("columns.tax"), kind: "money" },
    { key: "collected", label: r("columns.collected"), kind: "money" },
    { key: "due", label: r("columns.stillOwed"), kind: "money" },
    { key: "average", label: r("columns.average"), kind: "money" },
  ];
  const salesCells = (row: Omit<POSReportRow, "id" | "name">) => ({
    sales: row.sales,
    items: row.items,
    gross: row.gross,
    discount: row.discount,
    refunds: row.refunds,
    net: row.net,
    tax: row.tax,
    collected: row.collected,
    due: row.due,
    average: row.average,
  });
  const group = (title: string, rows: POSReportRow[], unnamed: string): ExportSection => ({
    title,
    columns: [{ key: "name", label: r("columns.name") }, ...salesColumns],
    rows: rows.map((row) => ({ cells: { name: row.name || unnamed, ...salesCells(row) } })),
  });

  const moneyColumns: ExportColumn[] = [
    { key: "name", label: r("columns.name") },
    { key: "cash", label: r("columns.cash"), kind: "money" },
    { key: "other", label: r("columns.otherTenders"), kind: "money" },
    { key: "collected", label: r("columns.moneyIn"), kind: "money" },
    { key: "refunded", label: r("columns.paidBack"), kind: "money" },
    { key: "net", label: r("columns.net"), kind: "money" },
  ];
  const money = (title: string, rows: POSReportMoneyRow[], unnamed: string): ExportSection => ({
    title,
    columns: moneyColumns,
    rows: rows.map((row) => ({ cells: { name: row.name || unnamed, cash: row.cash, other: row.other, collected: row.collected, refunded: row.refunded, net: row.net } })),
    note: r("moneyBasis"),
  });

  const sum = (key: "amount" | "refunded" | "net") => report.byTender.reduce((total, row) => total + row[key], 0);
  const tenderRows: ExportRow[] = report.byTender.map((row) => ({
    cells: { tender: tender(row.method), payments: row.count, amount: row.amount, refunded: row.refunded, net: row.net },
  }));
  if (report.byTender.length > 1) {
    tenderRows.push({ cells: { tender: r("tenderTotal"), payments: report.byTender.reduce((total, row) => total + row.count, 0), amount: sum("amount"), refunded: sum("refunded"), net: sum("net") }, style: "total" });
  }

  const totals = report.sessionTotals;
  const sessionRows: ExportRow[] = report.sessions.map((row) => ({
    cells: {
      number: row.number,
      register: row.register,
      openedBy: row.openedBy,
      opened: when(row.openedAt),
      closed: row.status === "open" ? r("open") : when(row.closedAt),
      float: row.openingFloat,
      sales: row.salesCount,
      cashIn: row.cashIn,
      cashOut: row.cashOut,
      expected: row.expectedCash,
      counted: row.countedCash ?? null,
      variance: row.variance ?? null,
      otherVariance: row.otherVariance ?? null,
    },
  }));
  sessionRows.push({
    cells: {
      number: r("sessionTotals", { closed: totals.closed, open: totals.open }),
      float: totals.openingFloat,
      sales: totals.salesCount,
      cashIn: totals.cashIn,
      cashOut: totals.cashOut,
      expected: totals.expectedCash,
      counted: totals.countedCash,
      variance: totals.variance,
    },
    style: "total",
  });
  if (report.sessionsTotal > report.sessions.length) {
    sessionRows.push({ cells: { number: r("sessionsCut", { shown: report.sessions.length, total: report.sessionsTotal }) }, style: "note" });
  }
  if (report.outsideDrawers.salesCount > 0) {
    sessionRows.push({ cells: { number: r("outsideDrawers", { count: report.outsideDrawers.salesCount }), expected: report.outsideDrawers.cash }, style: "note" });
  }

  const sections: ExportSection[] = [
    { title: r("summary"), columns: salesColumns, rows: [{ cells: salesCells(report.totals), style: "total" }], note: r("basis") },
    // G11: the trend and the hours, as tables (the screen's charts have no place in a file).
    {
      title: r(report.trend.unit === "month" ? "trendByMonth" : "trendByDay"),
      columns: [
        { key: "key", label: r(report.trend.unit === "month" ? "columns.month" : "columns.day") },
        { key: "sales", label: r("columns.sales"), kind: "number" },
        { key: "net", label: r("thisPeriod"), kind: "money" },
        { key: "previousKey", label: r("columns.previousDay") },
        { key: "previousNet", label: r("previousPeriod"), kind: "money" },
      ],
      rows: report.trend.rows.map((row) => ({
        cells: {
          key: report.trend.unit === "day" ? formatDay(row.key, locale) : row.key,
          sales: row.sales,
          net: row.net,
          previousKey: row.previousKey ? (report.trend.unit === "day" ? formatDay(row.previousKey, locale) : row.previousKey) : "",
          previousNet: row.previousNet,
        },
      })),
      note: r("vsPreviousNote", { from: formatDay(report.previous.from, locale), to: formatDay(report.previous.to, locale) }),
    },
    {
      title: r("byHour"),
      columns: [
        { key: "hour", label: r("columns.hour") },
        { key: "sales", label: r("columns.sales"), kind: "number" },
        { key: "net", label: r("columns.net"), kind: "money" },
      ],
      rows: report.byHour.filter((row) => row.sales || row.net).map((row) => ({ cells: { hour: `${String(row.hour).padStart(2, "0")}:00`, sales: row.sales, net: row.net } })),
    },
    group(r("byCashier"), report.byCashier, r("unknownCashier")),
    group(r("byRegister"), report.byRegister, r("noRegister")),
    ...(report.byBranch.length > 1 ? [group(r("byBranch"), report.byBranch, r("noRegister"))] : []),
    {
      title: r("byTender"),
      columns: [
        { key: "tender", label: r("columns.tender") },
        { key: "payments", label: r("columns.payments"), kind: "number" },
        { key: "amount", label: r("columns.moneyIn"), kind: "money" },
        { key: "refunded", label: r("columns.paidBack"), kind: "money" },
        { key: "net", label: r("columns.net"), kind: "money" },
      ],
      rows: tenderRows,
    },
    money(r("moneyByCashier"), report.moneyByCashier, r("unknownCashier")),
    money(r("moneyByRegister"), report.moneyByRegister, r("noRegister")),
    {
      title: r("sessions"),
      columns: [
        { key: "number", label: r("columns.session") },
        { key: "register", label: r("columns.register") },
        { key: "openedBy", label: r("columns.openedBy") },
        { key: "opened", label: r("columns.opened") },
        { key: "closed", label: r("columns.closed") },
        { key: "float", label: r("columns.float"), kind: "money" },
        { key: "sales", label: r("columns.sales"), kind: "number" },
        { key: "cashIn", label: r("columns.cashIn"), kind: "money" },
        { key: "cashOut", label: r("columns.cashOut"), kind: "money" },
        { key: "expected", label: r("columns.expected"), kind: "money" },
        { key: "counted", label: r("columns.counted"), kind: "money" },
        { key: "variance", label: r("columns.variance"), kind: "money" },
        { key: "otherVariance", label: r("columns.otherVariance"), kind: "money" },
      ],
      rows: sessionRows,
    },
  ];

  const { from, to } = report.period;
  return {
    title: r("title"),
    business: ctx.businessName,
    meta: [
      { label: t("reports.ui.period"), value: t("reports.ui.periodRange", { from: formatDay(from, locale), to: formatDay(to, locale) }) },
      { label: t("reports.ui.branch"), value: nameOf(report.branches, report.locationId) || t("reports.ui.allBranches") },
      { label: r("registerFilter"), value: nameOf(report.registers, report.registerId) || r("allRegisters") },
      { label: r("cashierFilter"), value: nameOf(report.cashiers, report.cashierId) || r("allCashiers") },
      { label: t("reports.ui.currency"), value: report.currency },
    ],
    currency: report.currency,
    locale,
    direction: ctx.direction,
    sections,
    footer: t("reports.ui.generatedAt", { when: ctx.generatedAt }),
    filename: `sales-history-${from}_${to}`,
  };
}
