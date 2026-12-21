"use client";

import { useEffect, useMemo, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Info } from "@/components/icons/i/info";
import { ListFilter } from "@/components/icons/i/list-filter";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import Link from "@/components/language/link";
import { dashboardDayPresets, PeriodPicker, presetOfDays, type DayPreset } from "@/components/common/period-picker";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { EmptyState } from "@/components/common/empty-state";
import { TableFrame } from "@/components/common/table-frame";
import { PaymentStatusBadge, SaleStatusBadge } from "@/components/sales/sales-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localDateToDay } from "@/lib/dates/date-filter";
import {
  customerSalesHref,
  lastTwelveMonths,
  type CustomerPurchases,
  type PurchaseDays,
  type PurchaseItemRow,
} from "@/lib/customers/customer-purchases-rules";
import type { SaleRow } from "@/lib/sales/sale-read";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { CustomerTabContext } from "../customer-tabs";

const PAGE_SIZE = 10;

type SalesPage = { rows: SaleRow[]; total: number; page: number; limit: number };

/**
 * The customer page's Purchases tab (T1): for a period of days (every date
 * until one is picked), how many sales and what they came to, the average
 * sale, the first and last purchase, what came back, what they owe now (the
 * dues readers only: the server leaves it out for anyone else), the products
 * they buy most, and the sales themselves, each opening its page. Everything
 * is the viewer's branches' only, as the sales list.
 */
export function CustomerPurchasesTab({ customer }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();

  const [period, setPeriod] = useState<PurchaseDays>({ from: "", to: "" });
  // The business's today, from the server once it answers; the browser's until then.
  const [today, setToday] = useState(() => localDateToDay(new Date()));
  // The last answer stays on screen while the next period loads.
  const [data, setData] = useState<CustomerPurchases | null>(null);
  const [answered, setAnswered] = useState<{ key: string; error: string | null } | null>(null);
  const [page, setPage] = useState(1);
  const [sales, setSales] = useState<SalesPage | null>(null);
  const [salesAnswered, setSalesAnswered] = useState<{ key: string; error: string | null } | null>(null);
  const [rank, setRank] = useState<"byAmount" | "byQty">("byAmount");
  const fp = useCurrencyFormatter(data?.summary.currency);

  const key = `${period.from}|${period.to}`;
  const loading = answered?.key !== key;
  const error = answered?.key === key ? answered.error : null;

  const presets = useMemo<DayPreset[]>(() => {
    const named = dashboardDayPresets(today, tSafe);
    const year: DayPreset = { id: "last12Months", label: tSafe("customers.purchases.last12Months", "Last 12 months"), ...lastTwelveMonths(today) };
    // A year sits between "This month" and "All time".
    const all = named.findIndex((preset) => preset.id === "all");
    return all < 0 ? [...named, year] : [...named.slice(0, all), year, ...named.slice(all)];
  }, [today, tSafe]);

  useEffect(() => {
    let live = true;
    apiClient
      .get<CustomerPurchases>(`/api/customers/${customer.id}/purchases`, { query: { from: period.from, to: period.to } })
      .then((answer) => {
        if (!live) return;
        setData(answer);
        setToday(answer.today);
        setPage(1);
        setAnswered({ key, error: null });
      })
      .catch((caught: unknown) => {
        if (live) setAnswered({ key, error: describeApiError(caught, tSafe("customers.purchases.loadFailed", "Purchase history could not be loaded")) });
      });
    return () => {
      live = false;
    };
  }, [customer.id, key, period.from, period.to, tSafe]);

  // The sales list reads the window the summary answered, so both hold the same sales.
  const windowFrom = data?.window.from ?? null;
  const windowTo = data?.window.to ?? null;
  const ready = data !== null;
  const salesKey = `${windowFrom}|${windowTo}|${page}`;
  const salesLoading = salesAnswered?.key !== salesKey;
  const salesError = salesAnswered?.key === salesKey ? salesAnswered.error : null;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    apiClient
      .get<SalesPage>("/api/sales", { query: { customerId: customer.id, from: windowFrom, to: windowTo, page, limit: PAGE_SIZE } })
      .then((answer) => {
        if (!live) return;
        setSales(answer);
        setSalesAnswered({ key: salesKey, error: null });
      })
      .catch((caught: unknown) => {
        if (live) setSalesAnswered({ key: salesKey, error: describeApiError(caught, tSafe("customers.purchases.salesFailed", "The sales could not be loaded")) });
      });
    return () => {
      live = false;
    };
  }, [customer.id, page, ready, salesKey, tSafe, windowFrom, windowTo]);

  const day = (iso: string | null) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—");
  const count = (value: number) => format.number(value);
  const quantity = (row: PurchaseItemRow) => `${format.number(row.qty, { maximumFractionDigits: Math.max(0, row.decimals) })}${row.unit ? ` ${row.unit}` : ""}`;

  const summary = data?.summary;
  const items = data ? data.topItems[rank] : [];
  const pages = sales ? Math.max(1, Math.ceil(sales.total / sales.limit)) : 1;

  return (
    <div className="space-y-4" data-testid="customer-purchases">
      <div className="flex flex-wrap items-center gap-2">
        <PeriodPicker
          presets={presets}
          activePresetId={presetOfDays(presets, period)?.id}
          value={period}
          today={today}
          align="start"
          onSelectPreset={(preset) => setPeriod({ from: preset.from, to: preset.to })}
          onApplyRange={setPeriod}
          triggerClassName="h-9 text-sm sm:w-56"
        />
        {loading && data ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" aria-hidden /> : null}
        <Button variant="secondary" size="sm" className="sm:ms-auto" asChild>
          <Link href={customerSalesHref(customer.id, period)}>
            <ListFilter className="h-4 w-4" />
            {tSafe("customers.purchases.viewAllInSales", "View all in Sales")}
          </Link>
        </Button>
      </div>

      {error ? <p className="rounded-md border border-status-danger-line bg-status-danger-soft px-3 py-2 text-sm text-status-danger-ink">{error}</p> : null}

      {data?.scoped ? (
        <p className="text-muted-foreground flex items-start gap-2 text-xs">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {tSafe("customers.purchases.scoped", "Sales at your branches only, so these figures are theirs, not the whole business's.")}
        </p>
      ) : null}

      {!summary ? (
        <StatStripSkeleton items={7} />
      ) : (
        <StatStrip data-testid="customer-purchases-summary">
          <StatStripCell
            label={tSafe("customers.purchases.sales", "Sales")}
            value={count(summary.sales)}
            hint={summary.voided > 0 ? tSafe("customers.purchases.voidedHint", "{count} voided, not counted", { count: summary.voided }) : undefined}
          />
          <StatStripCell label={tSafe("customers.purchases.spent", "Total spent")} value={fp(summary.spent)} hint={tSafe("customers.purchases.netHint", "{amount} after returns", { amount: fp(summary.net) })} />
          <StatStripCell label={tSafe("customers.purchases.average", "Average sale")} value={fp(summary.average)} />
          <StatStripCell
            label={tSafe("customers.purchases.returns", "Returns")}
            value={fp(summary.returnedAmount)}
            hint={tSafe("customers.purchases.returnsCount", "{count} returns", { count: summary.returns })}
          />
          <StatStripCell label={tSafe("customers.purchases.firstPurchase", "First purchase")} value={day(summary.firstAt)} />
          <StatStripCell label={tSafe("customers.purchases.lastPurchase", "Last purchase")} value={day(summary.lastAt)} />
          {summary.owed !== undefined ? (
            <StatStripCell
              label={tSafe("customers.purchases.owed", "Owes now")}
              value={fp(summary.owed)}
              hint={tSafe("customers.purchases.owedHint", "Every date, not just this period")}
              tone={summary.owed > 0 ? "rose" : undefined}
            />
          ) : null}
        </StatStrip>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card className="min-w-0">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle>{tSafe("customers.purchases.topItems", "Most bought items")}</CardTitle>
            <Tabs value={rank} onValueChange={(next) => setRank(next as typeof rank)}>
              <TabsList>
                {(["byAmount", "byQty"] as const).map((option) => (
                  <TabsTrigger key={option} value={option}>
                    {option === "byAmount" ? tSafe("customers.purchases.byAmount", "By amount") : tSafe("customers.purchases.byQty", "By quantity")}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent>
            {!data ? (
              <Skeleton className="h-32 w-full" />
            ) : items.length === 0 ? (
              <p className="text-muted-foreground text-sm">{tSafe("customers.purchases.noItems", "Nothing bought in this period.")}</p>
            ) : (
              <ol className="divide-y" data-testid="customer-purchases-items">
                {items.map((row, index) => (
                  <li key={`${row.productId}:${row.variantId ?? ""}`} className="flex items-center gap-3 py-2">
                    <span className="text-muted-foreground w-5 shrink-0 text-end text-xs tabular-nums">{index + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{row.name}</span>
                        {/* A combo is one item, in whole combos: its parts are not listed apart (docs/COMBO_PLAN.md §6 Phase 4A). */}
                        {row.combo ? (
                          <Badge variant="info" className="shrink-0 px-1.5 py-0 text-micro" data-testid="customer-purchases-combo">
                            {tSafe("customers.purchases.comboBadge", "Combo")}
                          </Badge>
                        ) : null}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">
                        {[row.sku, tSafe("customers.purchases.times", "on {count} sales", { count: row.times })].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <div className="shrink-0 text-end">
                      <p className="text-sm font-semibold tabular-nums">{rank === "byAmount" ? fp(row.amount) : quantity(row)}</p>
                      <p className="text-muted-foreground text-xs tabular-nums">{rank === "byAmount" ? quantity(row) : fp(row.amount)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle>{tSafe("customers.purchases.salesTitle", "Sales")}</CardTitle>
            {sales ? <span className="text-muted-foreground text-xs tabular-nums">{tSafe("customers.purchases.salesCount", "{count} sales", { count: sales.total })}</span> : null}
          </CardHeader>
          <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
            {salesError ? <p className="px-6 pb-6 text-sm text-status-danger-ink sm:px-0 sm:pb-0">{salesError}</p> : null}
            {!sales ? (
              <div className="px-6 pb-6 sm:px-0 sm:pb-0">
                <Skeleton className="h-40 w-full" />
              </div>
            ) : sales.rows.length === 0 ? (
              <EmptyState kind="empty" size="sm" icon={<ShoppingBag />} title={tSafe("customers.purchases.noSales", "No sales in this period.")} />
            ) : (
              // The card has no side padding on a phone: the frame keeps the inset the rest of the card has.
              <TableFrame className={cn("mx-6 sm:mx-0", salesLoading && "opacity-60")}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("customers.purchases.columns.sale", "Sale")}</TableHead>
                    <TableHead className="hidden md:table-cell">{tSafe("customers.purchases.columns.branch", "Branch")}</TableHead>
                    <TableHead className="hidden text-end sm:table-cell">{tSafe("customers.purchases.columns.items", "Items")}</TableHead>
                    <TableHead className="text-end">{tSafe("customers.purchases.columns.total", "Total")}</TableHead>
                    <TableHead>{tSafe("customers.purchases.columns.status", "Status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sales.rows.map((row) => (
                    <TableRow key={row.id} className={cn(row.status === "voided" && "text-muted-foreground")}>
                      <TableCell className="whitespace-nowrap">
                        <Link href={`/sales/${row.id}`} className={cn("font-mono text-sm font-medium underline-offset-4 hover:underline", row.status === "voided" && "line-through")}>
                          {row.number}
                        </Link>
                        <div className="text-muted-foreground text-xs">{format.dateTime(new Date(row.soldAt), { dateStyle: "medium", timeStyle: "short" })}</div>
                      </TableCell>
                      <TableCell className="hidden text-sm md:table-cell">{row.locationName || "—"}</TableCell>
                      <TableCell className="hidden text-end text-sm tabular-nums sm:table-cell">{format.number(row.itemCount, { maximumFractionDigits: 3 })}</TableCell>
                      <TableCell className="text-end whitespace-nowrap tabular-nums">
                        <span className="font-semibold">{fp(row.total)}</span>
                        {row.returnedTotal > 0 ? <div className="text-muted-foreground text-xs">−{fp(row.returnedTotal)}</div> : null}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {row.status !== "voided" ? <PaymentStatusBadge status={row.paymentStatus} dueKind={row.dueKind} /> : null}
                          {row.status !== "completed" ? <SaleStatusBadge status={row.status} /> : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            )}
            {sales && pages > 1 ? (
              <div className="flex items-center justify-between gap-2 px-6 py-3 sm:px-0 sm:pb-0">
                <span className="text-muted-foreground text-xs tabular-nums">
                  {tSafe("customers.purchases.page", "Page {page} of {pages}", { page: sales.page, pages })}
                </span>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={salesLoading || page <= 1}
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                    aria-label={tSafe("customers.purchases.previous", "Previous page")}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={salesLoading || page >= pages}
                    onClick={() => setPage((current) => Math.min(pages, current + 1))}
                    aria-label={tSafe("customers.purchases.next", "Next page")}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
