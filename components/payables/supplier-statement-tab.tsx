"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { dashboardDayPresets, PeriodPicker, presetOfDays } from "@/components/common/period-picker";
import { useMoney } from "@/components/accounting/accounting-ui";
import { PayablesAgingStrip, useDayFormat } from "@/components/payables/payables-aging";
import { OpeningDuesPanel } from "@/components/receivables/opening-dues-panel";
import type { SupplierTabContext } from "@/components/suppliers/supplier-tabs";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localDateToDay } from "@/lib/dates/date-filter";
import type { SupplierStatement, SupplierStatementEntry, SupplierStatementKind } from "@/lib/payables/statements";
import { cn } from "@/lib/utils";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";

/**
 * The supplier page's Statement tab (G2): what the business owes this
 * supplier, from its opening dues, bills, payments, reversed payments and
 * returns, with a running balance over a period; and, as of today, how far
 * past due the open bills are, less the supplier's advances and return
 * credits. Below, the opening dues carried over from the old system.
 */
export function SupplierStatementTab({ supplier, permissions, refresh }: SupplierTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const dayText = useDayFormat();
  // Every date until a period is picked. `version` is bumped when an opening due is entered or reversed: the statement is read again.
  const [query, setQuery] = useState({ from: "", to: "", version: 0 });
  // The business's today, as the server counts it for a statement with no last day; the browser's until one loads.
  const [today, setToday] = useState(() => localDateToDay(new Date()));
  const [statement, setStatement] = useState<SupplierStatement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const periods = useMemo(() => dashboardDayPresets(today, tSafe), [today, tSafe]);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ statement: SupplierStatement }>(`/api/accounting/payables/suppliers/${supplier.id}`, { query: { from: query.from, to: query.to } })
      .then((data) => {
        if (!live) return;
        setStatement(data.statement);
        if (!query.to) setToday(data.statement.toDay);
        setError(null);
      })
      .catch((caught) => {
        if (live) setError(describeApiError(caught, tSafe("payables.statement.failed", "The statement could not be loaded")));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [supplier.id, query, tSafe]);

  const show = (range: { from: string; to: string }) => {
    setLoading(true);
    setQuery((current) => ({ ...range, version: current.version }));
  };

  const kindLabel: Record<SupplierStatementKind, string> = {
    opening: tSafe("payables.statement.kind.opening", "Opening due"),
    opening_reversal: tSafe("payables.statement.kind.opening_reversal", "Opening due reversed"),
    bill: tSafe("payables.statement.kind.bill", "Bill"),
    payment: tSafe("payables.statement.kind.payment", "Payment"),
    payment_reversal: tSafe("payables.statement.kind.payment_reversal", "Payment reversed"),
    return: tSafe("payables.statement.kind.return", "Return"),
    bill_void: tSafe("payables.statement.kind.bill_void", "Bill voided"),
    return_refund: tSafe("payables.statement.kind.return_refund", "Return credit paid back"),
    advance_refund: tSafe("payables.statement.kind.advance_refund", "Advance paid back"),
  };
  // An opening due has no page of its own: the panel below lists it.
  const hrefOf = (row: SupplierStatementEntry) =>
    row.kind === "opening" || row.kind === "opening_reversal"
      ? null
      : row.kind === "bill" || row.kind === "bill_void"
        ? `/purchases/bills/${row.id}`
        : row.kind === "payment" || row.kind === "payment_reversal" || row.kind === "advance_refund"
          ? `/purchases/payments/${row.id}`
          : `/purchases/returns/${row.id}`;

  if (!statement) {
    return error ? (
      <div className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-sm text-status-danger-ink">{error}</div>
    ) : (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("payables.statement.loading", "Loading the statement…")}
      </p>
    );
  }

  const inCredit = statement.closing < 0 || statement.rows.some((row) => row.balance < 0) || statement.opening < 0;
  const period = statement.fromDay
    ? tSafe("payables.statement.period", "{from} to {to}", { from: dayText(statement.fromDay), to: dayText(statement.toDay) })
    : tSafe("payables.statement.periodAll", "Everything up to {to}", { to: dayText(statement.toDay) });

  return (
    <div className="space-y-4" data-testid="supplier-payables-statement">
      {statement.scoped ? (
        <div className="flex items-start gap-2 rounded-control border border-status-info-line bg-status-info-soft px-3 py-2 text-sm text-status-info-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>{tSafe("payables.statement.scoped", "Your branches' documents only: the balance and what is overdue are theirs.")}</p>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("payables.statement.owedNow", "Owed now")}</CardTitle>
          <CardDescription>
            {tSafe("payables.statement.owedNowHint", "Open bills by days past their due date, as of today. Payment terms: {days} days.", {
              days: statement.supplier.paymentTermsDays,
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PayablesAgingStrip aging={statement.aging} advance={statement.advance} credits={statement.credits} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("payables.statement.title", "Statement")}</CardTitle>
          <CardDescription>{period}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <PeriodPicker
              presets={periods}
              activePresetId={presetOfDays(periods, query)?.id}
              value={query}
              today={today}
              align="start"
              onSelectPreset={(preset) => show({ from: preset.from, to: preset.to })}
              onApplyRange={show}
              triggerClassName="h-9 text-sm sm:w-56"
            />
            {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden /> : null}
            <div className="sm:ms-auto">
              <ExportButtons
                endpoint={`/api/accounting/statements/suppliers/${supplier.id}`}
                params={{ ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}) }}
              />
            </div>
          </div>
          {error ? <p className="text-sm text-status-danger-ink">{error}</p> : null}
        </CardContent>
        <CardContent className={cn("overflow-x-auto p-0", loading && "opacity-60")}>
          <table className="w-full text-sm" data-testid="supplier-payables-statement-rows">
            <thead>
              <tr className="border-y bg-subtle text-start text-caption text-ink-3">
                <th className="hidden w-[120px] px-4 py-2 font-medium sm:table-cell">{tSafe("payables.statement.date", "Date")}</th>
                <th className="px-4 py-2 font-medium sm:px-2">{tSafe("payables.statement.document", "Document")}</th>
                <th className="hidden px-2 py-2 text-end font-medium sm:table-cell">{tSafe("payables.statement.debit", "Billed")}</th>
                <th className="hidden px-2 py-2 text-end font-medium sm:table-cell">{tSafe("payables.statement.credit", "Paid or credited")}</th>
                <th className="px-4 py-2 text-end font-medium">{tSafe("payables.statement.balance", "Balance")}</th>
              </tr>
            </thead>
            <tbody>
              {statement.fromDay ? (
                <tr className="border-b bg-muted/30">
                  <td className="hidden px-4 py-2 text-muted-foreground sm:table-cell">{dayText(statement.fromDay)}</td>
                  <td className="px-4 py-2 font-medium sm:px-2">{tSafe("payables.statement.opening", "Opening balance")}</td>
                  <td className="hidden sm:table-cell" />
                  <td className="hidden sm:table-cell" />
                  <td className="px-4 py-2 text-end font-medium tabular-nums">{money(statement.opening)}</td>
                </tr>
              ) : null}
              {statement.rows.map((row) => (
                <tr key={`${row.kind}-${row.id}`} className="border-b last:border-0" data-kind={row.kind}>
                  <td className="hidden px-4 py-2 text-muted-foreground sm:table-cell">
                    <DateCell date={row.date} format="medium" />
                  </td>
                  <td className="px-4 py-2 sm:px-2">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      {hrefOf(row) ? (
                        <Link href={hrefOf(row)!} className="font-mono font-medium underline-offset-4 hover:underline">
                          {row.number}
                        </Link>
                      ) : (
                        <span className="font-mono font-medium">{row.number}</span>
                      )}
                      <span className={cn("text-xs", row.kind === "payment_reversal" || row.kind === "bill_void" ? "text-status-danger-ink" : "text-muted-foreground")}>
                        {kindLabel[row.kind]}
                        {row.reference ? ` · ${row.reference}` : ""}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <span className="sm:hidden">
                        <DateCell date={row.date} format="medium" />
                        {" · "}
                      </span>
                      {row.location.name}
                    </p>
                    <p className="text-xs tabular-nums sm:hidden">
                      {row.debit > 0
                        ? tSafe("payables.statement.billedAmount", "Billed {amount}", { amount: money(row.debit) })
                        : tSafe("payables.statement.creditedAmount", "Paid or credited {amount}", { amount: money(row.credit) })}
                    </p>
                  </td>
                  <td className="hidden px-2 py-2 text-end tabular-nums sm:table-cell">{money(row.debit, { blankZero: true })}</td>
                  <td className="hidden px-2 py-2 text-end tabular-nums sm:table-cell">{money(row.credit, { blankZero: true })}</td>
                  <td className="px-4 py-2 text-end font-medium tabular-nums">{money(row.balance)}</td>
                </tr>
              ))}
              {statement.rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                    {tSafe("payables.statement.empty", "Nothing billed, paid or returned in this period.")}
                  </td>
                </tr>
              ) : null}
            </tbody>
            <tfoot>
              <tr className="border-t bg-muted/30 font-medium">
                <td className="hidden px-4 py-2 sm:table-cell" />
                <td className="px-4 py-2 sm:px-2">{tSafe("payables.statement.closing", "Closing balance")}</td>
                <td className="hidden px-2 py-2 text-end tabular-nums sm:table-cell">{money(statement.totals.debit)}</td>
                <td className="hidden px-2 py-2 text-end tabular-nums sm:table-cell">{money(statement.totals.credit)}</td>
                <td className="px-4 py-2 text-end tabular-nums" data-testid="supplier-statement-closing">
                  {money(statement.closing)}
                </td>
              </tr>
            </tfoot>
          </table>
          {inCredit ? (
            <p className="px-4 py-2 text-xs text-muted-foreground">
              {tSafe("payables.statement.inCredit", "A balance in brackets: the supplier holds your money (an advance or a return credit).")}
            </p>
          ) : null}
        </CardContent>
      </Card>
      <OpeningDuesPanel
        partyType="supplier"
        party={{ id: supplier.id, name: supplier.name }}
        permissions={permissions}
        paymentTermsDays={supplier.paymentTermsDays ?? 0}
        onChanged={() => {
          setQuery((current) => ({ ...current, version: current.version + 1 }));
          // What the business owes them, in the page header, moved with it.
          void refresh();
        }}
      />
    </div>
  );
}
