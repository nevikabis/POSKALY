"use client";

import Link from "@/components/language/link";
import type { ChangesInEquity } from "@/lib/accounting/statements/changes-in-equity";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import type { EquityFigures, EquityLine } from "@/lib/accounting/statements/equity-shape";
import { COMPARE_COLUMN } from "@/lib/accounting/statements/statement-shapes";
import { isComparisonView } from "@/lib/accounting/statements/statement-period";
import { changePercent, STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";
import { EQUITY_LINE_TEXT, type StatementTextKey } from "@/lib/accounting/statements/statement-text";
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
import { TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export type ChangesInEquityQuery = ProfitAndLossQuery;

/**
 * Accounting → Statements → Changes in equity: the owner's stake at the
 * start (each equity account, and the profit kept from before), the period's
 * profit, the money the owner put in and took out, and the stake at the end,
 * which is the balance sheet's total equity on the period's last day. Split,
 * a column per month, or the period beside the one before it or a year
 * earlier.
 */
export function ChangesInEquityView({
  equity,
  locations,
  query,
  clock,
}: {
  equity: ChangesInEquity;
  locations: Array<{ _id: string; name: string }>;
  query: ChangesInEquityQuery;
  clock: StatementClock;
}) {
  const { text, range, account, equityMovement, day } = useStatementText();
  const money = useMoney();
  const layout = useLayout(equity.layout, equity.currency);
  const span = 2 + (layout.split ? layout.heads.length : 1);
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>) => (layout.split ? layout.cells(amount, byColumn) : [money(amount)]);
  const figure = (key: keyof EquityFigures) => Object.fromEntries(Object.entries(equity.columns ?? {}).map(([column, figures]) => [column, figures[key]]));
  const location = equity.locationId ? `&location=${equity.locationId}` : "";
  const where = `from=${equity.from}&to=${equity.to}${location}`;
  const compared = equity.layout.columns.find((column) => column.key === COMPARE_COLUMN);

  const lineRow = (line: EquityLine, label: (account: NonNullable<EquityLine["account"]>) => string) => (
    <AccountRow
      key={line.key}
      line={{
        accountId: line.key,
        code: line.account?.code ?? "",
        name: line.account ? label(line.account) : text(EQUITY_LINE_TEXT[line.key] ?? "accounting.statements.account"),
        systemKey: null,
        depth: 0,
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

  const before = (key: keyof EquityFigures) => {
    if (!isComparisonView(equity.layout.view) || !compared?.from || !compared.to) return undefined;
    const value = equity.columns?.[COMPARE_COLUMN]?.[key];
    if (value === undefined) return undefined;
    const change = changePercent(equity.figures[key], value);
    return `${text("accounting.statements.comparedWith", { when: range(compared.from, compared.to), amount: money(value) })}${change === null ? "" : ` (${change > 0 ? "+" : ""}${percent(change)})`}`;
  };
  const facts: Array<{ label: StatementTextKey; key: keyof EquityFigures }> = [
    { label: "accounting.statements.eq.opening", key: "opening" },
    { label: "accounting.statements.eq.profit", key: "profit" },
    { label: "accounting.statements.eq.ownerNet", key: "ownerNet" },
    { label: "accounting.statements.eq.closing", key: "closing" },
  ];

  return (
    <PageShell data-testid="changes-in-equity">
      <PageHeader
        title={text("accounting.statements.eq.title")}
        description={range(equity.from, equity.to)}
        actions={<ExportButtons endpoint="/api/accounting/statements/changes-in-equity" params={exportParams(query)} />}
      />
      <StatementToolbar value={query} clock={clock} locations={locations} views={STATEMENT_VIEW_OPTIONS.changesInEquity} />
      <StatStrip>
        {facts.map((fact) => (
          <StatStripCell key={fact.key} label={text(fact.label)} value={money(equity.figures[fact.key])} hint={before(fact.key)} />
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
              <HeadingRow label={text("accounting.statements.eq.opening")} span={span} />
              {equity.opening.lines.map((line) => lineRow(line, account))}
              <SumRow label={text("accounting.statements.eq.totalOpening")} amounts={amounts(equity.opening.total, equity.opening.byColumn)} />
              <HeadingRow label={text("accounting.statements.eq.changes")} span={span} />
              {equity.changes.lines.map((line) => lineRow(line, equityMovement))}
              <SumRow label={text("accounting.statements.eq.totalChanges")} amounts={amounts(equity.changes.total, equity.changes.byColumn)} />
              <SumRow strong label={text("accounting.statements.eq.closing")} amounts={amounts(equity.figures.closing, figure("closing"))} />
            </TableBody>
      </TableFrame>
      <MonthsCappedNote layout={equity.layout} />
      <p className="text-caption text-ink-3">
        {text("accounting.statements.eq.hint")}{" "}
        <Link href={`/accounting/statements/balance-sheet?asOf=${equity.to}${location}`} className="underline hover:text-foreground">
          {text("accounting.statements.eq.balanceSheetLink", { day: day(equity.to) })}
        </Link>
      </p>
      <PartialNote partial={equity.partial} locationId={equity.locationId} />
    </PageShell>
  );
}
