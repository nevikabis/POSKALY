"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { dashboardDayPresets, PeriodPicker, presetOfDays, type DayRange } from "@/components/common/period-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { useCurrency } from "@/providers/currency-provider";
import type { DaySummary } from "@/lib/dashboard/day-summary";
import { cn } from "@/lib/utils";

/**
 * The header's "Today's summary" (2026-10-28): one click opens the day's
 * selling, buying, stock, money by way of paying and profit in a modal. Today
 * by default; the period picker reaches any other days. The figures come
 * from GET /api/reports/day-summary, which reads the reports themselves; each
 * part opens the report it summarises. A part the viewer may not read is not
 * sent, and is not drawn.
 */

type Row = { label: string; value: React.ReactNode; strong?: boolean; muted?: boolean };

function Section({ title, href, linkLabel, rows, className }: { title: string; href?: string; linkLabel: string; rows: Row[]; className?: string }) {
  return (
    <section className={cn("rounded-xl border bg-card", className)}>
      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        {href ? (
          <Link href={href} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-action-ink">
            {linkLabel}
            <ArrowRight className="size-3" />
          </Link>
        ) : null}
      </header>
      <dl className="divide-y px-4">
        {rows.map((row) => (
          <div
            key={row.label}
            className={cn("flex items-center justify-between gap-3 py-2.5 text-sm", row.strong && "-mx-4 bg-muted/60 px-4 font-semibold")}
          >
            <dt className={cn(row.strong ? "text-foreground" : "text-muted-foreground")}>{row.label}</dt>
            <dd className={cn("tabular-nums", row.muted ? "text-muted-foreground" : "font-medium")}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function DaySummaryDialog() {
  const label = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice } = useCurrency();
  const [open, setOpen] = React.useState(false);
  const [range, setRange] = React.useState<DayRange | null>(null);
  const [summary, setSummary] = React.useState<DaySummary | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const money = (value: number | null | undefined) =>
    value === null || value === undefined ? "—" : value < 0 ? `-${formatPrice(-value)}` : formatPrice(value);
  const number = React.useMemo(() => new Intl.NumberFormat(`${locale}-u-nu-latn`, { maximumFractionDigits: 3 }), [locale]);
  const percent = (value: number | null) => (value === null ? "" : ` · ${value.toFixed(1)}%`);

  const load = React.useCallback(
    async (days: DayRange | null) => {
      setLoading(true);
      setError(null);
      try {
        setSummary(await apiClient.get<DaySummary>("/api/reports/day-summary", { query: days ? { from: days.from, to: days.to } : undefined }));
      } catch (caught) {
        setError(describeApiError(caught, label("daySummary.loadFailed", "The summary could not be loaded. Try again.")));
      } finally {
        setLoading(false);
      }
    },
    [label],
  );

  // Fresh figures each time it opens: a sale rung up a minute ago counts.
  React.useEffect(() => {
    if (open) void load(range);
  }, [open, range, load]);

  const today = summary?.today;
  // "All time" has no first day to send; the summary keeps to named days.
  const presets = React.useMemo(() => (today ? dashboardDayPresets(today, label).filter((preset) => preset.from) : []), [today, label]);
  const shown: DayRange | null = summary ? { from: summary.from, to: summary.to } : null;
  const active = shown ? presetOfDays(presets, shown) : undefined;
  const isToday = !!summary && summary.from === summary.today && summary.to === summary.today;
  const days = shown
    ? new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
        .formatRange(new Date(`${shown.from}T00:00:00.000Z`), new Date(`${shown.to}T00:00:00.000Z`))
    : "";
  const query = shown ? `from=${shown.from}&to=${shown.to}` : "";
  const openLabel = label("daySummary.openReport", "Open report");
  const title = isToday || !summary ? label("daySummary.title", "Today's summary") : label("daySummary.titlePeriod", "Summary");

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground hover:text-action-ink"
        aria-label={label("daySummary.title", "Today's summary")}
        title={label("daySummary.title", "Today's summary")}
        onClick={() => setOpen(true)}
      >
        <ClipboardList className="h-5 w-5" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // Opened again, it starts from today.
          if (!next) setRange(null);
        }}
      >
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="flex-row items-start justify-between gap-3 space-y-0 border-b px-5 py-4 pe-12 text-start">
          <div className="min-w-0">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{days}</DialogDescription>
          </div>
          <div className="flex items-center gap-1">
            {today && shown ? (
              <PeriodPicker
                presets={presets}
                activePresetId={active?.id}
                value={shown}
                today={today}
                align="end"
                onSelectPreset={(preset) => setRange({ from: preset.from, to: preset.to })}
                onApplyRange={(picked) => setRange(picked)}
              />
            ) : null}
            <Button variant="ghost" size="icon" onClick={() => void load(range)} disabled={loading} aria-label={label("daySummary.refresh", "Refresh")} title={label("daySummary.refresh", "Refresh")}>
              {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            </Button>
          </div>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {error ? <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : null}
          {!summary && !error ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {[0, 1, 2, 3].map((key) => (
                <Skeleton key={key} className="h-64 rounded-xl" />
              ))}
            </div>
          ) : null}
          {summary ? (
            <div className={cn("space-y-4 transition-opacity", loading && "opacity-60")}>
              {summary.sales || summary.purchases ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  {summary.sales ? (
                    <Section
                      title={label("daySummary.sales.title", "Sales summary")}
                      href={`/reports/sales?report=sales-by-day&${query}`}
                      linkLabel={openLabel}
                      rows={[
                        { label: label("daySummary.sales.transactions", "Transactions"), value: number.format(summary.sales.transactions) },
                        { label: label("daySummary.sales.gross", "Gross sales"), value: money(summary.sales.gross) },
                        { label: label("daySummary.sales.discount", "Discounts"), value: money(summary.sales.discount) },
                        { label: label("daySummary.sales.returns", "Returns"), value: money(summary.sales.returns) },
                        { label: label("daySummary.sales.net", "Net sales (before tax)"), value: money(summary.sales.net) },
                        { label: label("daySummary.sales.tax", "Tax"), value: money(summary.sales.tax) },
                        { label: label("daySummary.sales.total", "Total with tax"), value: money(summary.sales.total), strong: true },
                        { label: label("daySummary.sales.collected", "Money collected"), value: money(summary.sales.collected) },
                        { label: label("daySummary.sales.due", "Left on credit"), value: money(summary.sales.due) },
                        { label: label("daySummary.sales.items", "Items sold"), value: number.format(summary.sales.items) },
                        { label: label("daySummary.sales.average", "Average sale"), value: money(summary.sales.average) },
                      ]}
                    />
                  ) : null}
                  {summary.purchases ? (
                    <Section
                      title={label("daySummary.purchases.title", "Purchase summary")}
                      href={`/reports/purchasing?report=purchases-by-supplier&${query}`}
                      linkLabel={openLabel}
                      rows={[
                        { label: label("daySummary.purchases.receipts", "Goods received"), value: number.format(summary.purchases.receipts) },
                        { label: label("daySummary.purchases.received", "Value received"), value: money(summary.purchases.received) },
                        { label: label("daySummary.purchases.returns", "Returned to suppliers"), value: money(summary.purchases.returns) },
                        { label: label("daySummary.purchases.net", "Net purchase"), value: money(summary.purchases.net), strong: true },
                        { label: label("daySummary.purchases.billed", "Supplier bills"), value: money(summary.purchases.billed) },
                        { label: label("daySummary.purchases.paid", "Paid to suppliers"), value: money(summary.purchases.paid) },
                      ]}
                    />
                  ) : null}
                </div>
              ) : null}

              {summary.stock ? (
                <Section
                  title={label("daySummary.stock.title", "Stock summary")}
                  href={summary.stock.cost === null ? "/reports/inventory?report=stock-on-hand" : "/reports/inventory?report=stock-valuation"}
                  linkLabel={openLabel}
                  rows={[
                    ...(summary.stock.cost === null ? [] : [{ label: label("daySummary.stock.cost", "Stock on hand (at cost)"), value: money(summary.stock.cost) }]),
                    { label: label("daySummary.stock.retail", "Stock on hand (at selling price)"), value: money(summary.stock.retail) },
                    ...(summary.stock.margin === null ? [] : [{ label: label("daySummary.stock.margin", "Potential margin"), value: money(summary.stock.margin) }]),
                    { label: label("daySummary.stock.units", "Units in stock"), value: number.format(summary.stock.units) },
                    { label: label("daySummary.stock.low", "Low stock items"), value: number.format(summary.stock.low) },
                    { label: label("daySummary.stock.out", "Out of stock items"), value: number.format(summary.stock.out) },
                  ]}
                />
              ) : null}

              {summary.payments ? (
                <section className="rounded-xl border bg-card">
                  <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
                    <h3 className="text-sm font-semibold">{label("daySummary.payments.title", "Payment breakdown")}</h3>
                    <Link href={`/reports/sales?report=sales-by-tender&${query}`} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-action-ink">
                      {openLabel}
                      <ArrowRight className="size-3" />
                    </Link>
                  </header>
                  <div className="overflow-x-auto px-4">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-xs uppercase text-muted-foreground">
                          <th className="py-2.5 text-start font-medium">{label("daySummary.payments.method", "Way of paying")}</th>
                          <th className="py-2.5 text-end font-medium">{label("daySummary.payments.in", "Received")}</th>
                          <th className="py-2.5 text-end font-medium">{label("daySummary.payments.out", "Given back")}</th>
                          <th className="py-2.5 text-end font-medium">{label("daySummary.payments.net", "Net")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {summary.payments.rows.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-4 text-center text-muted-foreground">
                              {label("daySummary.payments.none", "No money moved in this period.")}
                            </td>
                          </tr>
                        ) : (
                          summary.payments.rows.map((row) => (
                            <tr key={row.method}>
                              <td className="py-2.5">{label(row.labelKey, row.method)}</td>
                              <td className="py-2.5 text-end tabular-nums">{money(row.in)}</td>
                              <td className="py-2.5 text-end tabular-nums">{money(row.out)}</td>
                              <td className="py-2.5 text-end font-medium tabular-nums">{money(row.net)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                      {summary.payments.rows.length > 1 ? (
                        <tfoot>
                          <tr className="border-t bg-muted/60 font-semibold">
                            <td className="py-2.5">{label("daySummary.payments.total", "Total")}</td>
                            <td className="py-2.5 text-end tabular-nums">{money(summary.payments.in)}</td>
                            <td className="py-2.5 text-end tabular-nums">{money(summary.payments.out)}</td>
                            <td className="py-2.5 text-end tabular-nums">{money(summary.payments.net)}</td>
                          </tr>
                        </tfoot>
                      ) : null}
                    </table>
                  </div>
                </section>
              ) : null}

              {summary.profit ? (
                <Section
                  title={label("daySummary.profit.title", "Profit")}
                  href={`/reports/profit?report=profit-by-period&${query}`}
                  linkLabel={openLabel}
                  rows={[
                    { label: label("daySummary.profit.cost", "Cost of goods sold"), value: money(summary.profit.cost) },
                    { label: `${label("daySummary.profit.gross", "Gross profit")}${percent(summary.profit.grossPercent)}`, value: money(summary.profit.gross) },
                    { label: label("daySummary.profit.expenses", "Expenses"), value: money(summary.profit.expenses) },
                    { label: label("daySummary.profit.net", "Net profit"), value: money(summary.profit.net), strong: true },
                    ...(summary.profit.coverage !== null && summary.profit.coverage < 100
                      ? [{ label: label("daySummary.profit.coverage", "Sales with a known cost"), value: `${summary.profit.coverage.toFixed(1)}%`, muted: true }]
                      : []),
                  ]}
                />
              ) : null}

              <div className="grid grid-cols-3 gap-3">
                {(
                  [
                    ["newCustomers", label("daySummary.counts.newCustomers", "New customers"), summary.counts.newCustomers, "/customers"],
                    ["lowStock", label("daySummary.counts.lowStock", "Low stock"), summary.counts.lowStock, "/inventory/low-stock"],
                    ["onShift", label("daySummary.counts.onShift", "Drawers open"), summary.counts.onShift, "/sales/register-sessions"],
                  ] as const
                )
                  .filter(([, , value]) => value !== null)
                  .map(([key, name, value, href]) => (
                    <Link key={key} href={href} className="rounded-xl border bg-card p-3 text-center transition-colors hover:border-primary/50">
                      <p className="text-xl font-semibold tabular-nums">{number.format(value ?? 0)}</p>
                      <p className="text-xs text-muted-foreground">{name}</p>
                    </Link>
                  ))}
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
      </Dialog>
    </>
  );
}
