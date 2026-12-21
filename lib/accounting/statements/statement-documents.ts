import { formatCurrency } from "@/lib/intl/money";
import type { ExportRow, ReportDocument } from "@/lib/exports/report-document";
import { formatDay, formatMonth } from "@/lib/exports/report-html";
import type { ColumnKey, StatementLine, StatementSection } from "@/lib/accounting/statements/statement-shapes";
import type { BalanceSheet, ExpenseReport, ProfitAndLoss } from "@/lib/accounting/statements/statements";
import type { CashBook } from "@/lib/accounting/statements/cash-book";
import type { CashFlow } from "@/lib/accounting/statements/cash-flow";
import type { ChangesInEquity } from "@/lib/accounting/statements/changes-in-equity";
import { isComparisonView, MAX_MONTH_COLUMNS } from "@/lib/accounting/statements/statement-period";
import { layoutCells, layoutHeads, type StatementLayout } from "@/lib/accounting/statements/statement-columns";
import type { TaxReport, TaxRateRow } from "@/lib/accounting/statements/tax-report";
import {
  accountLabel,
  CASH_FLOW_LINE_TEXT,
  EQUITY_LINE_TEXT,
  equityMovementLabel,
  sourceLabel,
  subtypeLabel,
  textOf,
  type Translate,
} from "@/lib/accounting/statements/statement-text";

/**
 * The statements laid out for a file (report-document.ts): the same result
 * the screen renders, in the same words. Pure: the route passes the reader's
 * translator, a test passes the English one.
 */

export interface DocumentContext {
  t: Translate;
  locale: string;
  direction?: "ltr" | "rtl";
  businessName: string;
  /** The branch filter's name, when there is one. */
  branchName?: string | null;
  /** "12 Oct 2026, 14:05", already in the business timezone. */
  generatedAt: string;
}

const range = (ctx: DocumentContext, from: string, to: string) => `${formatDay(from, ctx.locale)} – ${formatDay(to, ctx.locale)}`;

function baseMeta(ctx: DocumentContext, currency: string, period: { label: string; value: string }) {
  return [
    period,
    { label: textOf(ctx.t, "accounting.statements.branch"), value: ctx.branchName || textOf(ctx.t, "accounting.statements.allBranches") },
    { label: textOf(ctx.t, "accounting.statements.currency"), value: currency },
  ];
}

function partialNote(ctx: DocumentContext, partial: boolean, locationId: string | null): string | undefined {
  if (!partial) return undefined;
  return textOf(ctx.t, "accounting.statements.partial", {
    scope: textOf(ctx.t, locationId ? "accounting.statements.partialBranch" : "accounting.statements.partialScope"),
  });
}

function lineRows(ctx: DocumentContext, section: StatementSection, cells: (line: StatementLine) => ExportRow["cells"]): ExportRow[] {
  return section.lines.map((line) => ({
    depth: line.depth,
    cells: { code: line.code, account: accountLabel(ctx.t, line), ...cells(line) },
  }));
}

const percentOf = (part: number, whole: number) => (whole !== 0 ? Math.round((part / whole) * 10000) / 100 : null);

/**
 * A layout's amount columns in a file, worded like the screen's
 * (statement-columns.ts); `single` are the total view's own columns.
 */
function layoutColumns(ctx: DocumentContext, layout: StatementLayout, single: ReportDocument["sections"][number]["columns"]): ReportDocument["sections"][number]["columns"] {
  const { t } = ctx;
  const leading = [
    { key: "code", label: textOf(t, "accounting.statements.code") },
    { key: "account", label: textOf(t, "accounting.statements.account") },
  ];
  if (layout.view === "total") return [...leading, ...single];
  const heads = layoutHeads(layout, {
    amount: textOf(t, "accounting.statements.amount"),
    total: textOf(t, "accounting.statements.total"),
    change: textOf(t, "accounting.statements.change"),
    changePercent: textOf(t, "accounting.statements.changePercent"),
    noBranch: textOf(t, "accounting.statements.noBranch"),
    month: (month) => formatMonth(month, ctx.locale),
    side: (column) =>
      column.from && column.to ? range(ctx, column.from, column.to) : `${textOf(t, "accounting.statements.asOf")} ${formatDay(column.to ?? "", ctx.locale)}`,
  });
  return [...leading, ...heads];
}

/** A layout's cells for one line in a file, keyed as `layoutColumns` names them. */
function layoutRowCells(layout: StatementLayout, amount: number, byColumn: Record<ColumnKey, number | undefined> | undefined, currency: string): ExportRow["cells"] {
  return Object.fromEntries(layoutCells(layout, amount, byColumn, currency).map((cell) => [cell.key, cell.value]));
}

/** The view, as the file's meta says it (a balance sheet compares days, so it words its own). */
function layoutMeta(ctx: DocumentContext, layout: StatementLayout, { days = false }: { days?: boolean } = {}): ReportDocument["meta"] {
  const view = layout.view;
  if (view === "total") return [];
  const value = days && isComparisonView(view) ? textOf(ctx.t, `accounting.statements.bs.views.${view}`) : textOf(ctx.t, `accounting.statements.views.${view}`);
  return [{ label: textOf(ctx.t, "accounting.statements.view"), value }];
}

/** The note a month view over too long a period carries. */
const cappedNote = (ctx: DocumentContext, layout: StatementLayout) =>
  layout.monthsCapped ? textOf(ctx.t, "accounting.statements.monthsCapped", { count: MAX_MONTH_COLUMNS }) : undefined;

export function profitAndLossDocument(pl: ProfitAndLoss, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const columns = layoutColumns(ctx, pl.layout, [
    { key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" as const },
    { key: "share", label: textOf(t, "accounting.statements.percentOfSales"), kind: "percent" as const },
  ]);
  const netSales = pl.figures.netSales;
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>): ExportRow["cells"] =>
    pl.layout.view !== "total" ? layoutRowCells(pl.layout, amount, byColumn, pl.currency) : { amount, share: percentOf(amount, netSales) };
  const figure = (key: keyof ProfitAndLoss["figures"]) =>
    Object.fromEntries(Object.entries(pl.columns ?? {}).map(([column, figures]) => [column, figures[key] as number]));
  const rows: ExportRow[] = [];
  const block = (heading: Parameters<typeof textOf>[1], section: StatementSection, subtotal: Parameters<typeof textOf>[1]) => {
    if (section.lines.length === 0) return;
    rows.push({ style: "heading", cells: { account: textOf(t, heading) } });
    rows.push(...lineRows(ctx, section, (line) => amounts(line.amount, line.byColumn)));
    rows.push({ style: "subtotal", cells: { account: textOf(t, subtotal), ...amounts(section.total, section.byColumn) } });
  };
  block("accounting.statements.pl.revenue", pl.revenue, "accounting.statements.pl.netSales");
  block("accounting.statements.pl.costOfSales", pl.costOfSales, "accounting.statements.pl.totalCostOfSales");
  rows.push({ style: "subtotal", cells: { account: textOf(t, "accounting.statements.pl.grossProfit"), ...amounts(pl.figures.grossProfit, figure("grossProfit")) } });
  block("accounting.statements.pl.operatingExpenses", pl.operatingExpenses, "accounting.statements.pl.totalOperatingExpenses");
  rows.push({ style: "subtotal", cells: { account: textOf(t, "accounting.statements.pl.operatingProfit"), ...amounts(pl.figures.operatingProfit, figure("operatingProfit")) } });
  block("accounting.statements.pl.otherIncome", pl.otherIncome, "accounting.statements.pl.totalOtherIncome");
  block("accounting.statements.pl.otherExpenses", pl.otherExpenses, "accounting.statements.pl.totalOtherExpenses");
  rows.push({
    style: "total",
    cells: {
      account: textOf(t, pl.figures.netProfit < 0 ? "accounting.statements.pl.netLoss" : "accounting.statements.pl.netProfit"),
      ...amounts(pl.figures.netProfit, figure("netProfit")),
    },
  });
  const margin = pl.figures.grossMargin;
  return {
    title: textOf(t, "accounting.statements.pl.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, pl.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, pl.from, pl.to) }),
      {
        label: textOf(t, "accounting.statements.pl.grossMargin"),
        value: margin === null ? textOf(t, "accounting.statements.pl.noMargin") : `${margin.toFixed(2)}%`,
      },
      ...layoutMeta(ctx, pl.layout),
    ],
    currency: pl.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns,
        rows,
        indentKey: "account",
        note: [cappedNote(ctx, pl.layout), partialNote(ctx, pl.partial, pl.locationId)].filter(Boolean).join(" ") || undefined,
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `profit-and-loss-${pl.from}-${pl.to}`,
  };
}

export function balanceSheetDocument(bs: BalanceSheet, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const columns = layoutColumns(ctx, bs.layout, [{ key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" as const }]);
  const cells = (amount: number, byColumn?: Record<string, number | undefined>): ExportRow["cells"] =>
    bs.layout.view !== "total" ? layoutRowCells(bs.layout, amount, byColumn, bs.currency) : { amount };
  const figure = (pick: (figures: NonNullable<BalanceSheet["columns"]>[string]) => number) =>
    Object.fromEntries(Object.entries(bs.columns ?? {}).map(([column, figures]) => [column, pick(figures)]));
  const rows: ExportRow[] = [];
  const groups = (heading: Parameters<typeof textOf>[1], list: BalanceSheet["assets"], total: Parameters<typeof textOf>[1], amount: ExportRow["cells"]) => {
    rows.push({ style: "heading", cells: { account: textOf(t, heading) } });
    for (const group of list) {
      rows.push({ cells: { account: subtypeLabel(t, group.subtype) }, style: "subtotal" });
      rows.push(...lineRows(ctx, group.section, (line) => cells(line.amount, line.byColumn)).map((row) => ({ ...row, depth: (row.depth ?? 0) + 1 })));
    }
    rows.push({ style: "subtotal", cells: { account: textOf(t, total), ...amount } });
  };
  groups("accounting.statements.bs.assets", bs.assets, "accounting.statements.bs.totalAssets", cells(bs.totals.assets, figure((f) => f.totals.assets)));
  groups(
    "accounting.statements.bs.liabilities",
    bs.liabilities,
    "accounting.statements.bs.totalLiabilities",
    cells(bs.totals.liabilities, figure((f) => f.totals.liabilities)),
  );
  rows.push({ style: "heading", cells: { account: textOf(t, "accounting.statements.bs.equity") } });
  rows.push(...lineRows(ctx, bs.equity, (line) => cells(line.amount, line.byColumn)));
  rows.push({ cells: { account: textOf(t, "accounting.statements.bs.retainedEarnings"), ...cells(bs.retainedEarnings, figure((f) => f.retainedEarnings)) } });
  rows.push({ cells: { account: textOf(t, "accounting.statements.bs.currentEarnings"), ...cells(bs.currentEarnings, figure((f) => f.currentEarnings)) } });
  rows.push({ style: "subtotal", cells: { account: textOf(t, "accounting.statements.bs.totalEquity"), ...cells(bs.totals.equity, figure((f) => f.totals.equity)) } });
  rows.push({
    style: "total",
    cells: { account: textOf(t, "accounting.statements.bs.totalLiabilitiesAndEquity"), ...cells(bs.totals.liabilitiesAndEquity, figure((f) => f.totals.liabilitiesAndEquity)) },
  });
  if (bs.difference !== 0 || Object.values(bs.columns ?? {}).some((f) => f.difference !== 0)) {
    rows.push({ cells: { account: textOf(t, "accounting.statements.bs.difference"), ...cells(bs.difference, figure((f) => f.difference)) } });
  }
  return {
    title: textOf(t, "accounting.statements.bs.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, bs.currency, { label: textOf(t, "accounting.statements.asOf"), value: formatDay(bs.asOf, ctx.locale) }),
      ...layoutMeta(ctx, bs.layout, { days: true }),
    ],
    currency: bs.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns,
        rows,
        indentKey: "account",
        note: [textOf(t, "accounting.statements.bs.yearStart", { day: formatDay(bs.yearStart, ctx.locale) }), partialNote(ctx, bs.partial, bs.locationId)]
          .filter(Boolean)
          .join(" "),
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `balance-sheet-${bs.asOf}`,
  };
}

export function cashBookDocument(book: CashBook, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const summary = {
    columns: [
      { key: "code", label: textOf(t, "accounting.statements.code") },
      { key: "account", label: textOf(t, "accounting.statements.account") },
      { key: "opening", label: textOf(t, "accounting.statements.cashBook.opening"), kind: "money" as const },
      { key: "receipts", label: textOf(t, "accounting.statements.cashBook.receipts"), kind: "money" as const },
      { key: "payments", label: textOf(t, "accounting.statements.cashBook.payments"), kind: "money" as const },
      { key: "closing", label: textOf(t, "accounting.statements.cashBook.closing"), kind: "money" as const },
    ],
    rows: [
      ...book.accounts.map((row) => ({
        cells: { code: row.code, account: accountLabel(t, row), opening: row.opening, receipts: row.receipts, payments: row.payments, closing: row.closing },
      })),
      { style: "total" as const, cells: { account: textOf(t, "accounting.statements.total"), ...book.totals } },
    ],
    note: partialNote(ctx, book.partial, book.locationId),
  };
  const sections: ReportDocument["sections"] = [summary];
  if (book.detail) {
    const detail = book.detail;
    sections.push({
      title: `${detail.account.code} ${accountLabel(t, detail.account)}`,
      columns: [
        { key: "day", label: textOf(t, "accounting.statements.cashBook.day"), kind: "day" },
        { key: "journal", label: textOf(t, "accounting.statements.cashBook.journal") },
        { key: "document", label: textOf(t, "accounting.statements.cashBook.document") },
        { key: "description", label: textOf(t, "accounting.statements.cashBook.description") },
        { key: "against", label: textOf(t, "accounting.statements.cashBook.against") },
        { key: "receipt", label: textOf(t, "accounting.statements.cashBook.receipts"), kind: "money" },
        { key: "payment", label: textOf(t, "accounting.statements.cashBook.payments"), kind: "money" },
        { key: "balance", label: textOf(t, "accounting.statements.cashBook.balance"), kind: "money" },
      ],
      rows: [
        { style: "subtotal", cells: { day: book.from, description: textOf(t, "accounting.statements.cashBook.opening"), balance: detail.account.opening } },
        ...detail.entries.map((entry) => ({
          cells: {
            day: entry.day,
            journal: entry.number,
            document: [sourceLabel(t, entry.source.kind), entry.source.ref].filter(Boolean).join(" "),
            description: entry.lineMemo || entry.memo,
            against: entry.contra.map((contra) => accountLabel(t, contra)).join(", "),
            receipt: entry.receipt || null,
            payment: entry.payment || null,
            balance: entry.balance,
          },
        })),
        {
          style: "total",
          cells: {
            day: book.to,
            description: textOf(t, "accounting.statements.cashBook.closing"),
            receipt: detail.account.receipts,
            payment: detail.account.payments,
            balance: detail.account.closing,
          },
        },
      ],
    });
  }
  return {
    title: textOf(t, "accounting.statements.cashBook.title"),
    business: ctx.businessName,
    meta: baseMeta(ctx, book.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, book.from, book.to) }),
    currency: book.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections,
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `cash-book-${book.detail ? `${book.detail.account.code}-` : ""}${book.from}-${book.to}`,
  };
}

export function expensesDocument(report: ExpenseReport, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const split = report.layout.view !== "total";
  const cells = (amount: number, byColumn: Record<string, number | undefined> | undefined, share: number | null): ExportRow["cells"] =>
    split ? layoutRowCells(report.layout, amount, byColumn, report.currency) : { amount, share };
  const rows: ExportRow[] = [];
  for (const group of report.groups) {
    rows.push({ style: "heading", cells: { account: subtypeLabel(t, group.subtype) } });
    rows.push(...lineRows(ctx, group.section, (line) => cells(line.rollup, line.rollupByColumn, percentOf(line.rollup, report.total))));
    rows.push({
      style: "subtotal",
      cells: { account: textOf(t, "accounting.statements.total"), ...cells(group.section.total, group.section.byColumn, percentOf(group.section.total, report.total)) },
    });
  }
  rows.push({
    style: "total",
    cells: { account: textOf(t, "accounting.statements.expenses.total"), ...cells(report.total, report.byColumn, report.total !== 0 ? 100 : null) },
  });
  return {
    title: textOf(t, "accounting.statements.expenses.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, report.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, report.from, report.to) }),
      ...layoutMeta(ctx, report.layout),
    ],
    currency: report.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: layoutColumns(ctx, report.layout, [
          { key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" },
          { key: "share", label: textOf(t, "accounting.statements.share"), kind: "percent" },
        ]),
        rows,
        indentKey: "account",
        note: [textOf(t, "accounting.statements.expenses.hint"), cappedNote(ctx, report.layout), partialNote(ctx, report.partial, report.locationId)]
          .filter(Boolean)
          .join(" "),
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `expenses-by-category-${report.from}-${report.to}`,
  };
}

export function cashFlowDocument(flow: CashFlow, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const cells = (amount: number, byColumn?: Record<string, number | undefined>): ExportRow["cells"] =>
    flow.layout.view !== "total" ? layoutRowCells(flow.layout, amount, byColumn, flow.currency) : { amount };
  const figure = (key: keyof CashFlow["figures"]) => Object.fromEntries(Object.entries(flow.columns ?? {}).map(([column, figures]) => [column, figures[key]]));
  const lineRow = (line: CashFlow["operating"]["lines"][number], depth: number): ExportRow => ({
    depth,
    cells: {
      code: line.account?.code ?? "",
      account: line.account ? accountLabel(t, line.account) : textOf(t, CASH_FLOW_LINE_TEXT[line.key] ?? "accounting.statements.account"),
      ...cells(line.amount, line.byColumn),
    },
  });
  const rows: ExportRow[] = [];
  const activity = (section: CashFlow["investing"], heading: Parameters<typeof textOf>[1], total: Parameters<typeof textOf>[1]) => {
    rows.push({ style: "heading", cells: { account: textOf(t, heading) } });
    if (section.lines.length) rows.push(...section.lines.map((line) => lineRow(line, 0)));
    else rows.push({ style: "note", cells: { account: textOf(t, "accounting.statements.cf.none") } });
    rows.push({ style: "subtotal", cells: { account: textOf(t, total), ...cells(section.total, section.byColumn) } });
  };
  rows.push({ style: "heading", cells: { account: textOf(t, "accounting.statements.cf.operating") } });
  const operating = flow.operating.lines;
  rows.push(...operating.filter((line) => line.kind === "profit").map((line) => lineRow(line, 0)));
  for (const [kind, label] of [
    ["adjustment", "accounting.statements.cf.adjustments"],
    ["workingCapital", "accounting.statements.cf.workingCapital"],
  ] as const) {
    const lines = operating.filter((line) => line.kind === kind);
    if (!lines.length) continue;
    rows.push({ cells: { account: textOf(t, label) } });
    rows.push(...lines.map((line) => lineRow(line, 1)));
  }
  rows.push({ style: "subtotal", cells: { account: textOf(t, "accounting.statements.cf.totalOperating"), ...cells(flow.operating.total, flow.operating.byColumn) } });
  activity(flow.investing, "accounting.statements.cf.investing", "accounting.statements.cf.totalInvesting");
  activity(flow.financing, "accounting.statements.cf.financing", "accounting.statements.cf.totalFinancing");
  rows.push({ style: "total", cells: { account: textOf(t, "accounting.statements.cf.netChange"), ...cells(flow.figures.netChange, figure("netChange")) } });
  rows.push({ cells: { account: textOf(t, "accounting.statements.cf.opening"), ...cells(flow.figures.opening, figure("opening")) } });
  if (flow.figures.openingBalances !== 0 || Object.values(flow.columns ?? {}).some((figures) => figures.openingBalances !== 0)) {
    rows.push({ cells: { account: textOf(t, "accounting.statements.cf.openingBalances"), ...cells(flow.figures.openingBalances, figure("openingBalances")) } });
  }
  rows.push({ style: "total", cells: { account: textOf(t, "accounting.statements.cf.closing"), ...cells(flow.figures.closing, figure("closing")) } });
  if (flow.figures.difference !== 0 || Object.values(flow.columns ?? {}).some((figures) => figures.difference !== 0)) {
    rows.push({ cells: { account: textOf(t, "accounting.statements.cf.difference"), ...cells(flow.figures.difference, figure("difference")) } });
  }
  return {
    title: textOf(t, "accounting.statements.cf.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, flow.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, flow.from, flow.to) }),
      ...layoutMeta(ctx, flow.layout),
    ],
    currency: flow.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: layoutColumns(ctx, flow.layout, [{ key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" }]),
        rows,
        indentKey: "account",
        note: [textOf(t, "accounting.statements.cf.hint"), cappedNote(ctx, flow.layout), partialNote(ctx, flow.partial, flow.locationId)].filter(Boolean).join(" "),
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `cash-flow-${flow.from}-${flow.to}`,
  };
}

export function changesInEquityDocument(equity: ChangesInEquity, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const cells = (amount: number, byColumn?: Record<string, number | undefined>): ExportRow["cells"] =>
    equity.layout.view !== "total" ? layoutRowCells(equity.layout, amount, byColumn, equity.currency) : { amount };
  const figure = (key: keyof ChangesInEquity["figures"]) => Object.fromEntries(Object.entries(equity.columns ?? {}).map(([column, figures]) => [column, figures[key]]));
  const lineRow = (line: ChangesInEquity["opening"]["lines"][number], label: (account: NonNullable<typeof line.account>) => string): ExportRow => ({
    cells: {
      code: line.account?.code ?? "",
      account: line.account ? label(line.account) : textOf(t, EQUITY_LINE_TEXT[line.key] ?? "accounting.statements.account"),
      ...cells(line.amount, line.byColumn),
    },
  });
  const rows: ExportRow[] = [
    { style: "heading", cells: { account: textOf(t, "accounting.statements.eq.opening") } },
    ...equity.opening.lines.map((line) => lineRow(line, (account) => accountLabel(t, account))),
    { style: "subtotal", cells: { account: textOf(t, "accounting.statements.eq.totalOpening"), ...cells(equity.opening.total, equity.opening.byColumn) } },
    { style: "heading", cells: { account: textOf(t, "accounting.statements.eq.changes") } },
    ...equity.changes.lines.map((line) => lineRow(line, (account) => equityMovementLabel(t, account))),
    { style: "subtotal", cells: { account: textOf(t, "accounting.statements.eq.totalChanges"), ...cells(equity.changes.total, equity.changes.byColumn) } },
    { style: "total", cells: { account: textOf(t, "accounting.statements.eq.closing"), ...cells(equity.figures.closing, figure("closing")) } },
  ];
  return {
    title: textOf(t, "accounting.statements.eq.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, equity.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, equity.from, equity.to) }),
      ...layoutMeta(ctx, equity.layout),
    ],
    currency: equity.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: layoutColumns(ctx, equity.layout, [{ key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" }]),
        rows,
        indentKey: "account",
        note: [
          textOf(t, "accounting.statements.eq.hint"),
          textOf(t, "accounting.statements.eq.balanceSheetLink", { day: formatDay(equity.to, ctx.locale) }),
          cappedNote(ctx, equity.layout),
          partialNote(ctx, equity.partial, equity.locationId),
        ]
          .filter(Boolean)
          .join(" "),
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: `changes-in-equity-${equity.from}-${equity.to}`,
  };
}

export function taxReportDocument(report: TaxReport, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const rateName = (row: Pick<TaxRateRow, "name" | "code" | "compound">) =>
    [row.name, row.code ? `(${row.code})` : "", row.compound ? `· ${textOf(t, "accounting.taxReport.compound")}` : ""].filter(Boolean).join(" ");
  const rateColumns = [
    { key: "rate", label: textOf(t, "accounting.taxReport.rate") },
    { key: "percent", label: textOf(t, "accounting.taxReport.ratePercent"), kind: "percent" as const },
    { key: "taxable", label: textOf(t, "accounting.taxReport.taxable"), kind: "money" as const },
    { key: "tax", label: textOf(t, "accounting.taxReport.tax"), kind: "money" as const },
  ];
  const side = (title: Parameters<typeof textOf>[1], data: TaxReport["output"]) => ({
    title: textOf(t, title),
    columns: rateColumns,
    rows: [
      ...data.byRate.map((row) => ({ cells: { rate: rateName(row), percent: row.rate, taxable: row.taxable, tax: row.tax } })),
      ...(data.unallocated !== 0 ? [{ cells: { rate: textOf(t, "accounting.taxReport.notByRate"), tax: data.unallocated } }] : []),
      { style: "total" as const, cells: { rate: textOf(t, "accounting.statements.total"), tax: data.total } },
    ],
    note: data.scaledJournals ? textOf(t, "accounting.taxReport.scaled", { count: data.scaledJournals }) : undefined,
  });
  const months = {
    title: textOf(t, "accounting.taxReport.byMonth"),
    columns: [
      { key: "month", label: textOf(t, "accounting.taxReport.month") },
      { key: "side", label: textOf(t, "accounting.taxReport.side") },
      ...rateColumns,
    ],
    rows: report.months.flatMap((month) => {
      const entries: ExportRow[] = [];
      for (const [name, data] of [
        ["accounting.taxReport.output", report.output],
        ["accounting.taxReport.input", report.input],
      ] as const) {
        for (const row of data.byMonth.filter((entry) => entry.month === month)) {
          entries.push({ cells: { month: formatMonth(month, ctx.locale), side: textOf(t, name), rate: rateName(row), percent: row.rate, taxable: row.taxable, tax: row.tax } });
        }
        const rest = data.unallocatedByMonth[month] ?? 0;
        if (rest !== 0) entries.push({ cells: { month: formatMonth(month, ctx.locale), side: textOf(t, name), rate: textOf(t, "accounting.taxReport.notByRate"), tax: rest } });
      }
      const totals = report.monthly.find((entry) => entry.month === month);
      if (totals && (totals.output !== 0 || totals.input !== 0)) {
        entries.push({ style: "subtotal", cells: { month: formatMonth(month, ctx.locale), side: textOf(t, totals.net < 0 ? "accounting.taxReport.netReclaimable" : "accounting.taxReport.net"), tax: totals.net } });
      }
      return entries;
    }),
  };
  const exempt = {
    title: textOf(t, "accounting.taxReport.exempt"),
    columns: [
      { key: "day", label: textOf(t, "accounting.statements.cashBook.day"), kind: "day" as const },
      { key: "sale", label: textOf(t, "accounting.taxReport.sale") },
      { key: "kind", label: textOf(t, "accounting.taxReport.kind") },
      { key: "customer", label: textOf(t, "accounting.taxReport.customer") },
      { key: "reason", label: textOf(t, "accounting.taxReport.reason") },
      { key: "reference", label: textOf(t, "accounting.taxReport.reference") },
      { key: "amount", label: textOf(t, "accounting.statements.amount"), kind: "money" as const },
    ],
    rows: [
      ...report.exempt.rows.map((row) => ({
        cells: {
          day: row.day,
          sale: row.saleNumber,
          kind: textOf(t, `accounting.taxReport.kinds.${row.kind}`),
          customer: row.customerName || textOf(t, "accounting.taxReport.walkIn"),
          reason: `${row.reason} (${textOf(t, `accounting.taxReport.sources.${row.source}`)})`,
          reference: row.reference,
          amount: row.amount,
        },
      })),
      { style: "total" as const, cells: { day: null, sale: textOf(t, "accounting.taxReport.exemptTotal"), amount: report.exempt.total } },
    ],
    note: report.exempt.rows.length === 0 ? textOf(t, "accounting.taxReport.noExempt") : undefined,
  };
  return {
    title: textOf(t, "accounting.taxReport.title"),
    business: ctx.businessName,
    meta: [
      ...baseMeta(ctx, report.currency, { label: textOf(t, "accounting.statements.period"), value: range(ctx, report.from, report.to) }),
      { label: textOf(t, report.net < 0 ? "accounting.taxReport.netReclaimable" : "accounting.taxReport.net"), value: formatCurrency(Math.abs(report.net), report.currency) },
    ],
    currency: report.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [side("accounting.taxReport.output", report.output), side("accounting.taxReport.input", report.input), months, exempt],
    footer: [textOf(t, "accounting.taxReport.notAReturn"), textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt })].join(" "),
    filename: `tax-report-${report.from}-${report.to}`,
  };
}
