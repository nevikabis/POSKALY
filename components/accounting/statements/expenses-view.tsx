"use client";

import type { ExpenseReport } from "@/lib/accounting/statements/statements";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";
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
import type { ProfitAndLossQuery } from "@/components/accounting/statements/profit-and-loss-view";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export type ExpenseReportQuery = ProfitAndLossQuery & { costOfSales: boolean };

/**
 * Accounting → Statements → Expenses by category: each expense account's
 * total for the period (a parent with what is under it), its share of the
 * whole, grouped by kind. Cost of sales on request. Split, a column per
 * branch or month, or the period beside the one before it or a year earlier.
 */
export function ExpensesView({
  report,
  locations,
  query,
  clock,
}: {
  report: ExpenseReport;
  locations: Array<{ _id: string; name: string }>;
  query: ExpenseReportQuery;
  clock: StatementClock;
}) {
  const { text, range, subtype } = useStatementText();
  const money = useMoney();
  const layout = useLayout(report.layout, report.currency);
  const share = (value: number) => percent(report.total ? (value / report.total) * 100 : null);
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>) =>
    layout.split ? layout.cells(amount, byColumn) : [money(amount), share(amount)];
  const span = 2 + (layout.split ? layout.heads.length : 2);
  const ledger = (accountId: string) =>
    `/accounting/ledger?account=${accountId}&from=${report.from}&to=${report.to}${report.locationId ? `&location=${report.locationId}` : ""}`;

  return (
    <PageShell data-testid="expense-report">
      <PageHeader
        title={text("accounting.statements.expenses.title")}
        description={range(report.from, report.to)}
        actions={<ExportButtons endpoint="/api/accounting/statements/expenses" params={exportParams(query, { costOfSales: query.costOfSales })} />}
      />
      <StatementToolbar
        value={query}
        clock={clock}
        locations={locations}
        views={STATEMENT_VIEW_OPTIONS.expenses}
        switches={[{ key: "costOfSales", label: text("accounting.statements.expenses.includeCostOfSales"), checked: query.costOfSales }]}
      />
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
                    <TableHead className="text-end">{text("accounting.statements.share")}</TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.groups.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={span} className="py-8 text-center text-small text-ink-3">
                    {text("accounting.statements.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                report.groups.flatMap((group) => [
                  <HeadingRow key={`${group.subtype}-h`} label={subtype(group.subtype)} span={span} />,
                  ...group.section.lines.map((line) => (
                    <AccountRow
                      key={line.accountId}
                      line={line}
                      amounts={amounts(line.rollup, line.rollupByColumn)}
                      ledgerHref={ledger(line.accountId)}
                    />
                  )),
                  <SumRow key={`${group.subtype}-t`} label={text("accounting.statements.total")} amounts={amounts(group.section.total, group.section.byColumn)} />,
                ])
              )}
              {report.groups.length ? (
                <SumRow strong label={text("accounting.statements.expenses.total")} amounts={amounts(report.total, report.byColumn)} />
              ) : null}
            </TableBody>
      </TableFrame>
      <MonthsCappedNote layout={report.layout} />
      <p className="text-caption text-ink-3">{text("accounting.statements.expenses.hint")}</p>
      <PartialNote partial={report.partial} locationId={report.locationId} />
    </PageShell>
  );
}
