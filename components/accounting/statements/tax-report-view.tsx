"use client";

import Link from "@/components/language/link";
import { formatMonth } from "@/lib/exports/report-html";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TaxReport, TaxSide } from "@/lib/accounting/statements/tax-report";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import type { StatementTextKey } from "@/lib/accounting/statements/statement-text";
import {
  ExportButtons,
  exportParams,
  PartialNote,
  StatementToolbar,
  useMoney,
  useStatementText,
  type StatementClock,
} from "@/components/accounting/statements/statement-ui";
import type { ProfitAndLossQuery } from "@/components/accounting/statements/profit-and-loss-view";
import { TaxSettlementCard } from "@/components/accounting/statements/tax-settlement-card";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export type TaxReportQuery = Omit<ProfitAndLossQuery, "view">;

/** A line of the by-month table: a rate's tax, or the tax no rate places. */
interface MonthLine {
  side: StatementTextKey;
  key: string;
  label: string;
  /** Null for the tax no rate places: it has no base. */
  taxable: number | null;
  tax: number;
}

/**
 * Accounting → Statements → Tax report: output tax (sales less returns) and
 * input tax (bills less purchase returns), by rate and by month, what is
 * owed or reclaimable, and the sales made under an exemption. Read from the
 * tax accounts' journals; the rates come from each document's snapshot.
 */
export function TaxReportView({
  report,
  locations,
  query,
  clock,
}: {
  report: TaxReport;
  locations: Array<{ _id: string; name: string }>;
  query: TaxReportQuery;
  clock: StatementClock;
}) {
  const { text, range, day, locale } = useStatementText();
  const money = useMoney();
  const netKey: StatementTextKey = report.net < 0 ? "accounting.taxReport.netReclaimable" : "accounting.taxReport.net";

  const side = (title: StatementTextKey, data: TaxSide, testId: string) => (
    <Card data-testid={testId}>
      <CardHeader>
        <CardTitle>{text(title)}</CardTitle>
      </CardHeader>
      <CardContent>
        <TableFrame bare>
          <TableHeader>
            <TableRow>
              <TableHead>{text("accounting.taxReport.rate")}</TableHead>
              <TableHead className="text-end">{text("accounting.taxReport.ratePercent")}</TableHead>
              <TableHead className="text-end">{text("accounting.taxReport.taxable")}</TableHead>
              <TableHead className="text-end">{text("accounting.taxReport.tax")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.byRate.map((row) => (
              <TableRow key={row.rateId}>
                <TableCell>
                  {row.name}
                  {row.code ? <span className="ms-1 text-caption text-ink-3">({row.code})</span> : null}
                  {row.compound ? <span className="ms-1 text-caption text-ink-3">· {text("accounting.taxReport.compound")}</span> : null}
                </TableCell>
                <TableCell className="text-end tabular-nums">{row.rate}%</TableCell>
                <TableCell className="text-end tabular-nums">{money(row.taxable)}</TableCell>
                <TableCell className="text-end tabular-nums">{money(row.tax)}</TableCell>
              </TableRow>
            ))}
            {data.unallocated !== 0 ? (
              <TableRow className="text-ink-3">
                <TableCell colSpan={3}>
                  {text("accounting.taxReport.notByRate")}
                </TableCell>
                <TableCell className="text-end tabular-nums">{money(data.unallocated)}</TableCell>
              </TableRow>
            ) : null}
            {data.byRate.length === 0 && data.unallocated === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="py-6 text-center text-small text-ink-3">
                  {text("accounting.taxReport.noTax")}
                </TableCell>
              </TableRow>
            ) : null}
            <TableRow className="border-t border-border bg-subtle font-semibold">
              <TableCell colSpan={3}>
                {text("accounting.statements.total")}
              </TableCell>
              <TableCell className="text-end tabular-nums">{money(data.total)}</TableCell>
            </TableRow>
          </TableBody>
        </TableFrame>
        {data.scaledJournals ? (
          <p className="px-4 py-2 text-caption text-ink-3">{text("accounting.taxReport.scaled", { count: data.scaledJournals })}</p>
        ) : null}
      </CardContent>
    </Card>
  );

  // Laid out as the file lays it out (statement-documents.ts): each side's rates, then what no rate
  // places, so a month's lines add up to its net, and a month moved only by tax typed by hand shows.
  const monthRows = report.months.flatMap((month) => {
    const rows: MonthLine[] = [];
    for (const [side, data] of [
      ["accounting.taxReport.output", report.output],
      ["accounting.taxReport.input", report.input],
    ] as const) {
      for (const row of data.byMonth.filter((entry) => entry.month === month)) {
        rows.push({ side, key: row.rateId, label: `${row.name} ${row.rate}%`, taxable: row.taxable, tax: row.tax });
      }
      const rest = data.unallocatedByMonth[month] ?? 0;
      if (rest !== 0) rows.push({ side, key: "not-by-rate", label: text("accounting.taxReport.notByRate"), taxable: null, tax: rest });
    }
    return rows.length ? [{ month, rows, totals: report.monthly.find((entry) => entry.month === month)! }] : [];
  });

  return (
    <PageShell data-testid="tax-report">
      <PageHeader
        title={text("accounting.taxReport.title")}
        description={range(report.from, report.to)}
        actions={<ExportButtons endpoint="/api/accounting/statements/tax" params={exportParams(query)} />}
      />
      <StatementToolbar value={query} clock={clock} locations={locations} />
      <StatStrip>
        {(
          [
            ["accounting.taxReport.output", report.output.total],
            ["accounting.taxReport.input", report.input.total],
            [netKey, Math.abs(report.net)],
          ] as Array<[StatementTextKey, number]>
        ).map(([label, value]) => (
          <StatStripCell key={label} label={text(label)} value={<span data-testid={`tax-${label.split(".").pop()}`}>{money(value)}</span>} />
        ))}
      </StatStrip>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {side("accounting.taxReport.output", report.output, "tax-output")}
        {side("accounting.taxReport.input", report.input, "tax-input")}
      </div>

      {/* G8: net sales by how their groups are reported, the boxes a VAT or GST return asks for. */}
      {report.treatments && report.treatments.length > 0 ? (
        <Card data-testid="tax-treatments">
          <CardHeader>
            <CardTitle>{text("accounting.taxReport.treatments")}</CardTitle>
            <p className="text-small text-ink-2">{text("accounting.taxReport.treatmentsHint")}</p>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableBody>
                {report.treatments.map((row) => (
                  <TableRow key={row.treatment}>
                    <TableCell>{text(`accounting.taxReport.treatment.${row.treatment}` as StatementTextKey)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(row.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
      ) : null}

      {/* G15, G16: what settlements moved (left out of the figures), and the tax held back from suppliers. */}
      {(report.settled && report.settled.journals > 0) || (report.withholding && report.withholding.total !== 0) ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {report.settled && report.settled.journals > 0 ? (
            <Card>
              <CardContent>
                <p className="text-caption text-ink-3">{text("accounting.taxReport.settled")}</p>
                <p className="mt-1 text-small tabular-nums">
                  {`${text("accounting.taxReport.output")}: ${money(report.settled.output)} · ${text("accounting.taxReport.input")}: ${money(report.settled.input)}`}
                </p>
              </CardContent>
            </Card>
          ) : null}
          {report.withholding && report.withholding.total !== 0 ? (
            <Card>
              <CardContent>
                <p className="text-caption text-ink-3">{text("accounting.taxReport.withholding")}</p>
                <p className="mt-1 text-figure-m tabular-nums">{money(report.withholding.total)}</p>
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{text("accounting.taxReport.byMonth")}</CardTitle>
        </CardHeader>
        <CardContent>
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{text("accounting.taxReport.month")}</TableHead>
                <TableHead>{text("accounting.taxReport.rate")}</TableHead>
                <TableHead className="text-end">{text("accounting.taxReport.taxable")}</TableHead>
                <TableHead className="text-end">{text("accounting.taxReport.tax")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {monthRows.map((entry) => [
                ...entry.rows.map((line, index) => (
                  <TableRow key={`${entry.month}-${line.side}-${line.key}`} className={line.taxable === null ? "border-b text-ink-3" : "border-b"}>
                    <TableCell className="whitespace-nowrap">{index === 0 ? formatMonth(entry.month, locale) : ""}</TableCell>
                    <TableCell>
                      <span className="text-caption text-ink-3">{text(line.side)} · </span>
                      {line.label}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{line.taxable === null ? "" : money(line.taxable)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(line.tax)}</TableCell>
                  </TableRow>
                )),
                <TableRow key={`${entry.month}-net`} className="bg-subtle font-medium">
                  <TableCell />
                  <TableCell colSpan={2}>
                    {text(entry.totals.net < 0 ? "accounting.taxReport.netReclaimable" : "accounting.taxReport.net")}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{money(Math.abs(entry.totals.net))}</TableCell>
                </TableRow>,
              ])}
              {monthRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-6 text-center text-small text-ink-3">
                    {text("accounting.taxReport.noTax")}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </TableFrame>
        </CardContent>
      </Card>

      <Card data-testid="tax-exempt">
        <CardHeader>
          <CardTitle>{text("accounting.taxReport.exempt")}</CardTitle>
          <p className="text-small text-ink-2">{text("accounting.taxReport.exemptHint")}</p>
        </CardHeader>
        <CardContent>
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{text("accounting.statements.cashBook.day")}</TableHead>
                <TableHead>{text("accounting.taxReport.sale")}</TableHead>
                <TableHead className="hidden md:table-cell">{text("accounting.taxReport.customer")}</TableHead>
                <TableHead>{text("accounting.taxReport.reason")}</TableHead>
                <TableHead className="text-end">{text("accounting.statements.amount")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.exempt.rows.map((row) => (
                <TableRow key={row.journalId} className="align-top">
                  <TableCell className="whitespace-nowrap">{day(row.day)}</TableCell>
                  <TableCell>
                    <Link href={`/sales/${row.saleId}`} className="hover:underline">
                      {row.saleNumber}
                    </Link>
                    <span className="block text-caption text-ink-3">{text(`accounting.taxReport.kinds.${row.kind}`)}</span>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{row.customerName || text("accounting.taxReport.walkIn")}</TableCell>
                  <TableCell>
                    {row.reason}
                    <span className="block text-caption text-ink-3">
                      {text(`accounting.taxReport.sources.${row.source}`)}
                      {row.reference ? ` · ${row.reference}` : ""}
                    </span>
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{money(row.amount)}</TableCell>
                </TableRow>
              ))}
              {report.exempt.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-small text-ink-3">
                    {text("accounting.taxReport.noExempt")}
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow className="border-t border-border bg-subtle font-semibold">
                  <TableCell colSpan={2}>
                    {text("accounting.taxReport.exemptTotal")}
                  </TableCell>
                  <TableCell className="hidden md:table-cell" />
                  <TableCell />
                  <TableCell className="text-end tabular-nums">{money(report.exempt.total)}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </TableFrame>
        </CardContent>
      </Card>
      {/* G15: optional — settle a period with the tax office. The whole business's: a branch view does not offer it. */}
      {report.partial ? null : <TaxSettlementCard from={report.from} to={report.to} />}
      <p className="text-caption text-ink-3">{text("accounting.taxReport.notAReturn")}</p>
      <PartialNote partial={report.partial} locationId={report.locationId} />
    </PageShell>
  );
}
