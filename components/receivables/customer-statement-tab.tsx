"use client";

import { useEffect, useMemo, useState } from "react";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dashboardDayPresets, PeriodPicker, presetOfDays } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { useMoney } from "@/components/accounting/accounting-ui";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { OpeningDuesPanel } from "@/components/receivables/opening-dues-panel";
import { CustomerWriteOffs } from "@/components/receivables/customer-write-offs";
import { RECEIVABLE_BUCKETS, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { SendReminderButton, SendStatementButton } from "@/components/receivables/customer-send-buttons";
import { CUSTOMER_SEND_PERMISSIONS, type CustomerContactFacts, type CustomerDeliveryReady } from "@/lib/receivables/customer-send-rules";
import type { CustomerTabContext } from "@/components/customers/customer-tabs";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localDateToDay } from "@/lib/dates/date-filter";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { CustomerStatement, CustomerStatementRow } from "@/lib/receivables/statements";
import { cn } from "@/lib/utils";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";

/** A business day ("YYYY-MM-DD") shown as a date, at midday so no timezone moves it. */
function DayCell({ day }: { day: string }) {
  return <DateCell date={`${day}T12:00:00`} format="medium" />;
}

function hrefOf(row: CustomerStatementRow): string | null {
  // An opening due has no page of its own: the panel below lists it.
  if (row.kind === "opening" || row.kind === "opening_reversal") return null;
  // Money review gaps 1 and 2: a write-off opens its sale (an opening due's has no page); a refund, its receipt.
  if (row.kind === "write_off" || row.kind === "write_off_reversal") return row.saleNumber ? `/sales/${row.id}` : null;
  if (row.kind === "advance_refund" || row.kind === "advance_refund_reversal") return `/accounting/receipts/${row.id}`;
  // A sale, a balance paid on it, its void and a return all open the sale (a return's id is its sale's).
  return row.kind === "receipt" || row.kind === "receipt_reversal" ? `/accounting/receipts/${row.id}` : `/sales/${row.id}`;
}

/**
 * The customer page's Statement tab (G2): every movement of what the customer
 * owes in date order with a running balance (a sale left owing puts it on; a
 * balance paid at the till, a return, a void and a receipt take it off; a
 * reversed receipt puts it back), for a range of days, and what they owe now
 * by days past the due day (Money review, C2 item 2), with their advance.
 * "Send reminder" and "Send statement" (C2 item 4) write to the customer
 * now; the statement is the period on screen.
 */
export function CustomerStatementTab({ customer, permissions, refresh }: CustomerTabContext) {
  const { tSafe, bucketLabel, kindLabel } = useReceivablesLabels();
  const money = useMoney();
  // Every date until a period is picked: from the first sale to today.
  const [period, setPeriod] = useState({ from: "", to: "" });
  const { from, to } = period;
  // The business's today, as the server counts it for a statement with no last day; the browser's until one loads.
  const [today, setToday] = useState(() => localDateToDay(new Date()));
  // The last statement read stays on screen while the next range loads.
  const [statement, setStatement] = useState<CustomerStatement | null>(null);
  // What the send buttons can use (the business's channels, the customer's contacts), with the statement.
  const [delivery, setDelivery] = useState<{ ready: CustomerDeliveryReady; contact: CustomerContactFacts } | null>(null);
  const [answered, setAnswered] = useState<{ query: string; error: string | null } | null>(null);
  // Bumped when an opening due is entered or reversed: the statement is read again.
  const [version, setVersion] = useState(0);
  const query = `${from}|${to}|${version}`;
  const loading = answered?.query !== query;
  const error = answered?.query === query ? answered.error : null;
  const canReceive = hasPermission(permissions, "sales.receipt");
  const canSend = hasPermission(permissions, [...CUSTOMER_SEND_PERMISSIONS]);
  const periods = useMemo(() => dashboardDayPresets(today, tSafe), [today, tSafe]);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ statement: CustomerStatement; delivery?: { ready: CustomerDeliveryReady; contact: CustomerContactFacts } }>(
        `/api/accounting/receivables/customers/${customer.id}`,
        { query: { from, to } },
      )
      .then((data) => {
        if (!live) return;
        setStatement(data.statement);
        setDelivery(data.delivery ?? null);
        if (!to) setToday(data.statement.toDay);
        setAnswered({ query, error: null });
      })
      .catch((caught: unknown) => {
        if (live) setAnswered({ query, error: describeApiError(caught, tSafe("receivables.statement.failed", "The statement could not be loaded")) });
      });
    return () => {
      live = false;
    };
  }, [customer.id, from, query, to, tSafe]);

  const owedNet = statement ? quantizeToCurrency(statement.aging.total - statement.advance, statement.currency) : 0;

  return (
    <div className="space-y-4" data-testid="customer-statement">
      <div className="flex flex-wrap items-end gap-3">
        <PeriodPicker
          presets={periods}
          activePresetId={presetOfDays(periods, period)?.id}
          value={period}
          today={today}
          align="start"
          onSelectPreset={(preset) => setPeriod({ from: preset.from, to: preset.to })}
          onApplyRange={setPeriod}
          triggerClassName="h-9 text-sm sm:w-56"
        />
        <div className="sm:ml-auto">
          <ExportButtons endpoint={`/api/accounting/statements/customers/${customer.id}`} params={{ ...(from ? { from } : {}), ...(to ? { to } : {}) }} />
        </div>
        {canSend && statement && delivery ? (
          <>
            <SendStatementButton customer={{ id: customer.id, name: customer.name }} ready={delivery.ready} contact={delivery.contact} period={period} />
            <SendReminderButton customer={{ id: customer.id, name: customer.name }} ready={delivery.ready} contact={delivery.contact} owed={owedNet} />
          </>
        ) : null}
        {canReceive ? (
          <Button size="sm" asChild>
            <Link href={`/accounting/receipts/new?customerId=${customer.id}`}>
              <HandCoins className="me-1.5 h-4 w-4" />
              {tSafe("receivables.receipts.new", "Receive payment")}
            </Link>
          </Button>
        ) : null}
      </div>

      {error ? <Notice tone="rose">{error}</Notice> : null}

      {!statement && loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.statement.loading", "Loading the statement…")}
        </p>
      ) : null}

      {statement ? (
        <>
          {statement.scoped ? (
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {tSafe("receivables.statement.scoped", "Your branches' sales and receipts only, so the balance is theirs, not the whole business's.")}
            </p>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tSafe("receivables.statement.nowDueTitle", "Owed now, by days past the due day")}</CardTitle>
            </CardHeader>
            <CardContent>
              {/* One strip, as the Purchases tab's figures (components/common/stat-strip.tsx). */}
              <StatStrip data-testid="statement-aging">
                {RECEIVABLE_BUCKETS.map((bucket) => (
                  <StatStripCell
                    key={bucket}
                    label={bucketLabel(bucket)}
                    value={money(statement.aging[bucket])}
                    tone={bucket === "over_90" && statement.aging[bucket] > 0 ? "rose" : undefined}
                  />
                ))}
                <StatStripCell label={tSafe("receivables.receipts.advance", "Advance")} value={money(statement.advance)} tone={statement.advance > 0 ? "sky" : undefined} />
                <StatStripCell label={tSafe("receivables.aging.net", "Owed after advances")} value={money(owedNet)} strong />
              </StatStrip>
              {statement.advance > 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {tSafe("receivables.statement.advanceHint", "An advance is money paid ahead that no sale has taken yet; apply it from its receipt.")}{" "}
                  <Link href={`/accounting/receipts?customerId=${customer.id}&advance=1`} className="text-action-ink underline-offset-4 hover:underline">
                    {tSafe("receivables.form.seeAdvances", "See those receipts")}
                  </Link>
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card className={cn("transition-opacity", loading && "opacity-60")} aria-busy={loading}>
            <CardHeader>
              <CardTitle className="text-base">{tSafe("receivables.statement.title", "Statement")}</CardTitle>
              <CardDescription>
                {statement.fromDay ? (
                  <>
                    <DayCell day={statement.fromDay} /> – <DayCell day={statement.toDay} />
                  </>
                ) : (
                  <>
                    {tSafe("receivables.statement.throughDay", "Every movement through")} <DayCell day={statement.toDay} />
                  </>
                )}
                {" · "}
                {tSafe("receivables.statement.bracketsHint", "a balance in brackets is an advance")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <TableFrame tableClassName="min-w-[520px]" data-testid="statement-rows">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("receivables.statement.date", "Date")}</TableHead>
                    <TableHead>{tSafe("receivables.statement.document", "Document")}</TableHead>
                    <TableHead className="hidden lg:table-cell">{tSafe("receivables.receipts.branch", "Branch")}</TableHead>
                    <TableHead className="text-end">{tSafe("receivables.statement.debit", "Debit")}</TableHead>
                    <TableHead className="text-end">{tSafe("receivables.statement.credit", "Credit")}</TableHead>
                    <TableHead className="text-end">{tSafe("receivables.statement.balance", "Balance")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {statement.fromDay ? (
                    <TableRow className={TOTAL_ROW}>
                      <TableCell className="text-muted-foreground">
                        <DayCell day={statement.fromDay} />
                      </TableCell>
                      <TableCell colSpan={1}>
                        {tSafe("receivables.statement.opening", "Opening balance")}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell" />
                      <TableCell />
                      <TableCell />
                      <TableCell className="text-end tabular-nums">{money(statement.opening)}</TableCell>
                    </TableRow>
                  ) : null}
                  {statement.rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                        {tSafe("receivables.statement.empty", "Nothing owed or paid in these dates.")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    statement.rows.map((row, index) => (
                      <TableRow key={`${row.kind}-${row.id}-${row.number}-${index}`}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          <DayCell day={row.day} />
                        </TableCell>
                        <TableCell>
                          {hrefOf(row) ? (
                            <Link href={hrefOf(row)!} className="font-mono underline-offset-4 hover:underline">
                              {row.number}
                            </Link>
                          ) : (
                            <span className="font-mono">{row.number}</span>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {kindLabel(row.kind)}
                            {row.kind === "return" && row.saleNumber ? ` · ${row.saleNumber}` : ""}
                            {row.reference ? ` · ${row.reference}` : ""}
                            <span className="lg:hidden">{row.location.name ? ` · ${row.location.name}` : ""}</span>
                          </div>
                        </TableCell>
                        <TableCell className="hidden text-muted-foreground lg:table-cell">{row.location.name || "—"}</TableCell>
                        <TableCell className="text-end tabular-nums">{money(row.debit, { blankZero: true })}</TableCell>
                        <TableCell className="text-end tabular-nums">{money(row.credit, { blankZero: true })}</TableCell>
                        <TableCell className="text-end font-medium tabular-nums">{money(row.balance)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
                <tfoot>
                  <TableRow className={TOTAL_ROW}>
                    <TableCell colSpan={2}>
                      {tSafe("receivables.statement.closing", "Closing balance")}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell" />
                    <TableCell className="text-end tabular-nums">{money(statement.totals.debit)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(statement.totals.credit)}</TableCell>
                    <TableCell className="text-end tabular-nums" data-testid="statement-closing">
                      {money(statement.closing)}
                    </TableCell>
                  </TableRow>
                </tfoot>
              </TableFrame>
            </CardContent>
          </Card>
        </>
      ) : null}
      {/* Money review gap 1: write off open dues (a bad debt), and the customer's write-offs, undone from here. */}
      <CustomerWriteOffs
        customer={{ id: customer.id, name: customer.name }}
        permissions={permissions}
        version={version}
        onChanged={() => {
          setVersion((current) => current + 1);
          void refresh();
        }}
      />
      <OpeningDuesPanel partyType="customer" party={{ id: customer.id, name: customer.name }} permissions={permissions} onChanged={() => {
          setVersion((current) => current + 1);
          // What they owe, in the page header, moved with it.
          void refresh();
        }}
      />
    </div>
  );
}
