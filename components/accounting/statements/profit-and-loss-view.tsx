"use client";

import type { ProfitAndLoss } from "@/lib/accounting/statements/statements";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { COMPARE_COLUMN, type StatementSection } from "@/lib/accounting/statements/statement-shapes";
import { isComparisonView, type StatementPeriodKey, type StatementView } from "@/lib/accounting/statements/statement-period";
import { changePercent, STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";
import type { StatementTextKey } from "@/lib/accounting/statements/statement-text";
import {
  AccountRow,
  ExportButtons,
  exportParams,
  HeadingRow,
  LayoutHeadCells,
  MonthsCappedNote,
  PartialNote,
  percent,
  StatementToolbar,
  SumRow,
  useLayout,
  useMoney,
  useStatementText,
  type StatementClock,
} from "@/components/accounting/statements/statement-ui";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export interface ProfitAndLossQuery {
  period: StatementPeriodKey;
  from: string;
  to: string;
  location: string;
  view: StatementView;
}

/**
 * Accounting → Statements → Profit and loss: revenue less its deductions
 * (net sales), the cost of the goods sold (gross profit and margin), the
 * running costs (operating profit), other income and expenses, the net.
 * The columns: the period (with each line's share of sales), a column per
 * branch or month, or the period beside the one before it or a year earlier.
 */
export function ProfitAndLossView({
  pl,
  locations,
  query,
  clock,
}: {
  pl: ProfitAndLoss;
  locations: Array<{ _id: string; name: string }>;
  query: ProfitAndLossQuery;
  clock: StatementClock;
}) {
  const { text, range } = useStatementText();
  const money = useMoney();
  const layout = useLayout(pl.layout, pl.currency);
  const comparing = isComparisonView(pl.layout.view);
  const compared = pl.layout.columns.find((column) => column.key === COMPARE_COLUMN);
  const span = 2 + (layout.split ? layout.heads.length : 2);
  const ledger = (accountId: string) =>
    `/accounting/ledger?account=${accountId}&from=${pl.from}&to=${pl.to}${pl.locationId ? `&location=${pl.locationId}` : ""}`;
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>) =>
    layout.split ? layout.cells(amount, byColumn) : [money(amount), percent(pl.figures.netSales ? (amount / pl.figures.netSales) * 100 : null)];
  const figure = (key: keyof ProfitAndLoss["figures"]) =>
    Object.fromEntries(Object.entries(pl.columns ?? {}).map(([column, figures]) => [column, figures[key] as number]));
  const block = (heading: StatementTextKey, section: StatementSection, subtotal: StatementTextKey) =>
    section.lines.length === 0
      ? null
      : [
          <HeadingRow key={`${section.key}-h`} label={text(heading)} span={span} />,
          ...section.lines.map((line) => (
            <AccountRow key={line.accountId} line={line} amounts={amounts(line.amount, line.byColumn)} ledgerHref={ledger(line.accountId)} />
          )),
          <SumRow key={`${section.key}-t`} label={text(subtotal)} amounts={amounts(section.total, section.byColumn)} />,
        ];
  const empty = [pl.revenue, pl.costOfSales, pl.operatingExpenses, pl.otherIncome, pl.otherExpenses].every((section) => section.lines.length === 0);
  /** Under a comparison, a card says what the compared period read and the change. */
  const before = (key: keyof ProfitAndLoss["figures"]) => {
    if (!comparing || !compared?.from || !compared.to) return undefined;
    const value = pl.columns?.[COMPARE_COLUMN]?.[key] as number | undefined;
    if (value === undefined) return undefined;
    const change = changePercent(pl.figures[key] as number, value);
    return `${text("accounting.statements.comparedWith", { when: range(compared.from, compared.to), amount: money(value) })}${change === null ? "" : ` (${change > 0 ? "+" : ""}${percent(change)})`}`;
  };
  const facts: Array<{ label: StatementTextKey; value: string; hint?: string }> = [
    { label: "accounting.statements.pl.netSales", value: money(pl.figures.netSales), hint: before("netSales") },
    {
      label: "accounting.statements.pl.grossProfit",
      value: money(pl.figures.grossProfit),
      hint:
        before("grossProfit") ??
        (pl.figures.grossMargin === null ? text("accounting.statements.pl.noMargin") : `${text("accounting.statements.pl.grossMargin")} ${percent(pl.figures.grossMargin)}`),
    },
    { label: "accounting.statements.pl.operatingProfit", value: money(pl.figures.operatingProfit), hint: before("operatingProfit") },
    {
      label: pl.figures.netProfit < 0 ? "accounting.statements.pl.netLoss" : "accounting.statements.pl.netProfit",
      value: money(pl.figures.netProfit),
      hint: before("netProfit"),
    },
  ];

  return (
    <PageShell data-testid="profit-and-loss">
      <PageHeader
        title={text("accounting.statements.pl.title")}
        description={range(pl.from, pl.to)}
        actions={<ExportButtons endpoint="/api/accounting/statements/profit-and-loss" params={exportParams(query)} />}
      />
      <StatementToolbar value={query} clock={clock} locations={locations} views={STATEMENT_VIEW_OPTIONS.profitAndLoss} />
      <StatStrip>
        {facts.map((fact) => (
          <StatStripCell key={fact.label} label={text(fact.label)} value={fact.value} hint={fact.hint} />
        ))}
      </StatStrip>
      <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-[90px] sm:table-cell">{text("accounting.statements.code")}</TableHead>
                <TableHead>{text("accounting.statements.account")}</TableHead>
                {layout.split ? (
                  <LayoutHeadCells heads={layout.heads} />
                ) : (
                  <>
                    <TableHead className="text-end">{text("accounting.statements.amount")}</TableHead>
                    <TableHead className="text-end">{text("accounting.statements.percentOfSales")}</TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {empty ? (
                <TableRow>
                  <TableCell colSpan={span} className="py-8 text-center text-small text-ink-3">
                    {text("accounting.statements.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                <>
                  {block("accounting.statements.pl.revenue", pl.revenue, "accounting.statements.pl.netSales")}
                  {block("accounting.statements.pl.costOfSales", pl.costOfSales, "accounting.statements.pl.totalCostOfSales")}
                  <SumRow label={text("accounting.statements.pl.grossProfit")} amounts={amounts(pl.figures.grossProfit, figure("grossProfit"))} />
                  {block("accounting.statements.pl.operatingExpenses", pl.operatingExpenses, "accounting.statements.pl.totalOperatingExpenses")}
                  <SumRow label={text("accounting.statements.pl.operatingProfit")} amounts={amounts(pl.figures.operatingProfit, figure("operatingProfit"))} />
                  {block("accounting.statements.pl.otherIncome", pl.otherIncome, "accounting.statements.pl.totalOtherIncome")}
                  {block("accounting.statements.pl.otherExpenses", pl.otherExpenses, "accounting.statements.pl.totalOtherExpenses")}
                  <SumRow
                    strong
                    label={text(pl.figures.netProfit < 0 ? "accounting.statements.pl.netLoss" : "accounting.statements.pl.netProfit")}
                    amounts={amounts(pl.figures.netProfit, figure("netProfit"))}
                  />
                </>
              )}
            </TableBody>
      </TableFrame>
      <MonthsCappedNote layout={pl.layout} />
      <PartialNote partial={pl.partial} locationId={pl.locationId} />
    </PageShell>
  );
}
