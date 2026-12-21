"use client";

import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { XCircle } from "@/components/icons/i/x-circle";
import type { CashFlow } from "@/lib/accounting/statements/cash-flow";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import type { CashFlowFigures, CashFlowLine, CashFlowSection } from "@/lib/accounting/statements/cash-flow-shape";
import { COMPARE_COLUMN } from "@/lib/accounting/statements/statement-shapes";
import { isComparisonView } from "@/lib/accounting/statements/statement-period";
import { changePercent, STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";
import { CASH_FLOW_LINE_TEXT, type StatementTextKey } from "@/lib/accounting/statements/statement-text";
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

export type CashFlowQuery = ProfitAndLossQuery;

/**
 * Accounting → Statements → Cash flow: the net profit, the charges in it
 * that were not cash put back, the cash tied up or freed by the day-to-day
 * balances (operating); fixed assets bought and sold (investing); the
 * owner's money and loans (financing); and the cash at the start and the end,
 * which is the cash book's. Split, a column per month, or the period beside
 * the one before it or a year earlier.
 */
export function CashFlowView({
  flow,
  locations,
  query,
  clock,
}: {
  flow: CashFlow;
  locations: Array<{ _id: string; name: string }>;
  query: CashFlowQuery;
  clock: StatementClock;
}) {
  const { text, range, account } = useStatementText();
  const money = useMoney();
  const layout = useLayout(flow.layout, flow.currency);
  const span = 2 + (layout.split ? layout.heads.length : 1);
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>) => (layout.split ? layout.cells(amount, byColumn) : [money(amount)]);
  const figure = (key: keyof CashFlowFigures) => Object.fromEntries(Object.entries(flow.columns ?? {}).map(([column, figures]) => [column, figures[key]]));
  const where = `from=${flow.from}&to=${flow.to}${flow.locationId ? `&location=${flow.locationId}` : ""}`;
  const compared = flow.layout.columns.find((column) => column.key === COMPARE_COLUMN);
  const offBy = [flow.figures.difference, ...Object.values(flow.columns ?? {}).map((figures) => figures.difference)].find((value) => value !== 0) ?? 0;

  const lineRow = (line: CashFlowLine, depth: number) => (
    <AccountRow
      key={line.key}
      line={{
        accountId: line.key,
        code: line.account?.code ?? "",
        name: line.account ? account(line.account) : text(CASH_FLOW_LINE_TEXT[line.key] ?? "accounting.statements.account"),
        systemKey: null,
        depth,
        isActive: line.account?.isActive ?? true,
      }}
      amounts={amounts(line.amount, line.byColumn)}
      ledgerHref={
        line.account
          ? `/accounting/ledger?account=${line.account.id}&${where}`
          : line.key === "profit"
            ? `/accounting/statements/profit-and-loss?${where}`
            : undefined
      }
    />
  );
  const subheading = (key: string, label: string) => (
    <TableRow key={key}>
      <TableCell className="hidden sm:table-cell" />
      <TableCell colSpan={span - 1} className="text-caption font-medium text-ink-3">
        {label}
      </TableCell>
    </TableRow>
  );
  const none = (key: string) => (
    <TableRow key={key}>
      <TableCell className="hidden sm:table-cell" />
      <TableCell colSpan={span - 1} className="text-small text-ink-3">
        {text("accounting.statements.cf.none")}
      </TableCell>
    </TableRow>
  );
  const activity = (section: CashFlowSection, heading: StatementTextKey, total: StatementTextKey) => [
    <HeadingRow key={`${section.key}-h`} label={text(heading)} span={span} />,
    ...(section.lines.length ? section.lines.map((line) => lineRow(line, 0)) : [none(`${section.key}-none`)]),
    <SumRow key={`${section.key}-t`} label={text(total)} amounts={amounts(section.total, section.byColumn)} />,
  ];
  const operating = flow.operating.lines;
  const adjustments = operating.filter((line) => line.kind === "adjustment");
  const balances = operating.filter((line) => line.kind === "workingCapital");
  const showOpeningBalances = flow.figures.openingBalances !== 0 || Object.values(flow.columns ?? {}).some((figures) => figures.openingBalances !== 0);

  const before = (key: keyof CashFlowFigures) => {
    if (!isComparisonView(flow.layout.view) || !compared?.from || !compared.to) return undefined;
    const value = flow.columns?.[COMPARE_COLUMN]?.[key];
    if (value === undefined) return undefined;
    const change = changePercent(flow.figures[key], value);
    return `${text("accounting.statements.comparedWith", { when: range(compared.from, compared.to), amount: money(value) })}${change === null ? "" : ` (${change > 0 ? "+" : ""}${percent(change)})`}`;
  };
  const facts: Array<{ label: StatementTextKey; key: keyof CashFlowFigures }> = [
    { label: "accounting.statements.cf.totalOperating", key: "operating" },
    { label: "accounting.statements.cf.totalInvesting", key: "investing" },
    { label: "accounting.statements.cf.totalFinancing", key: "financing" },
    { label: "accounting.statements.cf.netChange", key: "netChange" },
  ];

  return (
    <PageShell data-testid="cash-flow">
      <PageHeader
        title={text("accounting.statements.cf.title")}
        description={range(flow.from, flow.to)}
        status={
          flow.partial ? null : offBy === 0 ? (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-success-ink">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {text("accounting.statements.cf.tiesOut")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-danger-ink">
              <XCircle className="h-4 w-4" aria-hidden />
              {text("accounting.statements.cf.offBy", { amount: money(offBy) })}
            </span>
          )
        }
        actions={<ExportButtons endpoint="/api/accounting/statements/cash-flow" params={exportParams(query)} />}
      />
      <StatementToolbar value={query} clock={clock} locations={locations} views={STATEMENT_VIEW_OPTIONS.cashFlow} />
      <StatStrip>
        {facts.map((fact) => (
          <StatStripCell key={fact.key} label={text(fact.label)} value={money(flow.figures[fact.key])} hint={before(fact.key)} />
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
                  <TableHead className="text-end">{text("accounting.statements.amount")}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              <HeadingRow label={text("accounting.statements.cf.operating")} span={span} />
              {operating.filter((line) => line.kind === "profit").map((line) => lineRow(line, 0))}
              {adjustments.length ? [subheading("adjustments", text("accounting.statements.cf.adjustments")), ...adjustments.map((line) => lineRow(line, 1))] : null}
              {balances.length ? [subheading("balances", text("accounting.statements.cf.workingCapital")), ...balances.map((line) => lineRow(line, 1))] : null}
              <SumRow label={text("accounting.statements.cf.totalOperating")} amounts={amounts(flow.operating.total, flow.operating.byColumn)} />
              {activity(flow.investing, "accounting.statements.cf.investing", "accounting.statements.cf.totalInvesting")}
              {activity(flow.financing, "accounting.statements.cf.financing", "accounting.statements.cf.totalFinancing")}
              <SumRow strong label={text("accounting.statements.cf.netChange")} amounts={amounts(flow.figures.netChange, figure("netChange"))} />
              <SumRow label={text("accounting.statements.cf.opening")} amounts={amounts(flow.figures.opening, figure("opening"))} />
              {showOpeningBalances ? (
                <SumRow label={text("accounting.statements.cf.openingBalances")} amounts={amounts(flow.figures.openingBalances, figure("openingBalances"))} />
              ) : null}
              <SumRow strong label={text("accounting.statements.cf.closing")} amounts={amounts(flow.figures.closing, figure("closing"))} />
              {offBy !== 0 ? <SumRow label={text("accounting.statements.cf.difference")} amounts={amounts(flow.figures.difference, figure("difference"))} /> : null}
            </TableBody>
      </TableFrame>
      <MonthsCappedNote layout={flow.layout} />
      <p className="text-caption text-ink-3">{text("accounting.statements.cf.hint")}</p>
      <PartialNote partial={flow.partial} locationId={flow.locationId} />
    </PageShell>
  );
}
