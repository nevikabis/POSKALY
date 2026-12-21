"use client";

import { Fragment, useMemo, useState, useTransition, type ReactNode } from "react";
import { FileUp } from "@/components/icons/i/file-up";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateCell } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { AgingBar } from "@/components/common/aging-bar";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useMoney } from "@/components/accounting/accounting-ui";
import { OpeningDueImportDialog } from "@/components/receivables/opening-due-import-dialog";
import { RECEIVABLE_BUCKETS, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { SendReminderButton } from "@/components/receivables/customer-send-buttons";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";
import { useDayFormat } from "@/components/payables/payables-aging";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import type { CustomerDeliveryReady } from "@/lib/receivables/customer-send-rules";
import type { ReceivablesAging, ReceivablesAgingRow } from "@/lib/receivables/statements";
import { cn } from "@/lib/utils";
import type { StatusFamily } from "@/lib/status-registry";
import { ReportTable, type ReportTableColumn } from "@/components/reports/report-table";

const NO_DELIVERY: CustomerDeliveryReady = { email: false, sms: false };

/** How late each bucket is, as a status family: not due is fine, then rising trouble (B5). */
const BUCKET_FAMILY: Record<(typeof RECEIVABLE_BUCKETS)[number], StatusFamily> = {
  current: "success",
  d1_30: "info",
  d31_60: "warning",
  d61_90: "warning",
  over_90: "danger",
};

/**
 * Accounting → Receivables: what each customer owes on their open sales, by
 * days past the due day (Money review, C2 item 2: not yet due, 1–30, 31–60,
 * 61–90, over 90 days overdue), less the advances they paid that no sale has
 * taken yet, as of today or a past day (C2 item 1). Biggest debts first. A
 * table on a wide screen, one card per customer on a phone. Each customer
 * can be sent a payment reminder now (C2 item 4).
 */
export function ReceivablesAgingView({
  aging,
  locations,
  location,
  today,
  canReceive,
  canImportOpening = false,
  canSend = false,
  delivery = NO_DELIVERY,
}: {
  aging: ReceivablesAging;
  locations: Array<{ _id: string; name: string }>;
  /** The branch shown ("" = every branch the viewer sees). */
  location: string;
  /** The business's today: the as-of picker offers no later day. */
  today?: string;
  canReceive: boolean;
  /** `accounting.journal`: import customers' opening dues from a file. */
  canImportOpening?: boolean;
  /** CUSTOMER_SEND_PERMISSIONS: the "Send reminder" button on each row. */
  canSend?: boolean;
  /** The business's channels that can reach a customer now. */
  delivery?: CustomerDeliveryReady;
}) {
  const { tSafe, bucketLabel } = useReceivablesLabels();
  const money = useMoney();
  const dayText = useDayFormat();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [filter, setFilter] = useState("");
  const [importing, setImporting] = useState(false);

  const lastDay = today ?? aging.asOfDay;
  // A past day only: today is what the page shows without one.
  const asOf = aging.asOfDay < lastDay ? aging.asOfDay : "";
  const show = (next: { location: string; asOf: string }) => {
    const params = new URLSearchParams();
    if (next.location) params.set("location", next.location);
    if (next.asOf && next.asOf < lastDay) params.set("asOf", next.asOf);
    const query = params.toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  const changeBranch = (next: string) => show({ location: next, asOf });
  const changeAsOf = (next: string) => show({ location, asOf: next });

  const term = filter.trim().toLowerCase();
  const rows = useMemo(
    () => (term ? aging.rows.filter((row) => row.customer.name.toLowerCase().includes(term) || (row.customer.phone ?? "").includes(term)) : aging.rows),
    [aging.rows, term],
  );

  // The wide screen's table as the reports draw theirs (2026-10-27): any column sorts it.
  const agingColumns: ReportTableColumn<ReceivablesAgingRow>[] = [
    { id: "customer", header: tSafe("receivables.receipts.customer", "Customer"), cell: (row) => <CustomerCell row={row} />, sortValue: (row) => row.customer.name },
    ...RECEIVABLE_BUCKETS.map(
      (bucket): ReportTableColumn<ReceivablesAgingRow> => ({
        id: bucket,
        header: bucketLabel(bucket),
        numeric: true,
        sortValue: (row) => row.aging[bucket],
        cell: (row) => (
          <span className={cn(bucket === "over_90" && row.aging[bucket] > 0 && "text-status-danger-ink")}>{money(row.aging[bucket], { blankZero: true })}</span>
        ),
      }),
    ),
    { id: "owed", header: tSafe("receivables.aging.owed", "Owed"), numeric: true, sortValue: (row) => row.aging.total, cell: (row) => money(row.aging.total, { blankZero: true }) },
    {
      id: "advance",
      header: tSafe("receivables.receipts.advance", "Advance"),
      numeric: true,
      sortValue: (row) => row.advance,
      cell: (row) => <span className="text-status-info-ink">{money(row.advance, { blankZero: true })}</span>,
    },
    { id: "net", header: tSafe("receivables.aging.net", "Owed after advances"), numeric: true, sortValue: (row) => row.net, cell: (row) => <span className="font-medium">{money(row.net)}</span> },
    ...(canReceive || canSend
      ? [
          {
            id: "actions",
            header: "",
            cell: (row: ReceivablesAgingRow) => (
              <div className="flex items-center justify-end gap-1">
                {canSend && row.net > 0 ? <RowReminder row={row} delivery={delivery} iconOnly /> : null}
                {canReceive ? <ReceiveLink customerId={row.customer.id} name={row.customer.name} /> : null}
              </div>
            ),
            className: "w-10 text-end",
          },
        ]
      : []),
  ];

  return (
    <PageShell data-testid="receivables-aging">
      <PageHeader
        title={tSafe("receivables.aging.title", "Receivables")}
        description={tSafe("receivables.aging.asOfDue", "What customers owe as of {day}, by days past the due day", { day: dayText(aging.asOfDay) })}
        secondary={[
          <ExportButtons
            key="export"
            endpoint="/api/accounting/statements/receivables-aging"
            params={{ ...(location ? { location } : {}), ...(asOf ? { asOf } : {}) }}
          />,
          canImportOpening ? (
            <Button key="import" variant="secondary" onClick={() => setImporting(true)} data-testid="opening-due-import-open">
              <FileUp className="me-1.5 h-4 w-4" />
              {tSafe("openingDues.import.open", "Import opening dues")}
            </Button>
          ) : undefined,
        ]}
        more={[{ key: "receipts", label: tSafe("receivables.receipts.title", "Customer receipts"), icon: <HandCoins className="size-4" />, href: "/accounting/receipts" }]}
        primary={
          canReceive ? (
            <Button asChild>
              <Link href="/accounting/receipts/new">
                <HandCoins className="me-1.5 h-4 w-4" />
                {tSafe("receivables.receipts.new", "Receive payment")}
              </Link>
            </Button>
          ) : undefined
        }
      />
      {canImportOpening ? (
        <OpeningDueImportDialog
          open={importing}
          onOpenChange={setImporting}
          partyType="customer"
          branches={locations}
          today={aging.asOfDay}
          onFinished={() => router.refresh()}
        />
      ) : null}

      {/* B11: the branch, the day and the search in one toolbar row, no card, applied as they are chosen. */}
      <ReportToolbar label={tSafe("receivables.aging.filtersLabel", "Receivables filters")}>
        <ReportChoice
          label={tSafe("receivables.receipts.branch", "Branch")}
          value={location}
          options={[{ value: "", label: tSafe("receivables.receipts.allBranches", "All branches") }, ...locations.map((entry) => ({ value: entry._id, label: entry.name }))]}
          onChange={changeBranch}
          disabled={pending}
        />
        <div className="inline-flex items-center gap-2">
          <Label htmlFor="aging-as-of" className="whitespace-nowrap text-small text-ink-2">
            {tSafe("receivables.aging.asOfLabel", "As of")}
          </Label>
          <DateField id="aging-as-of" value={aging.asOfDay} onChange={changeAsOf} disabled={pending} disableAfter={dayToLocalDate(lastDay)} yearPicker />
        </div>
        <div className="relative w-full sm:ms-auto sm:w-72">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input
            id="aging-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={tSafe("receivables.aging.filterPlaceholder", "Name or phone")}
            aria-label={tSafe("receivables.aging.filter", "Find a customer")}
            className="ps-9"
            autoComplete="off"
          />
        </div>
      </ReportToolbar>

      {aging.scoped ? (
        <p className="flex items-start gap-2 text-caption text-ink-3">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {tSafe("receivables.aging.scoped", "Your branches' sales and receipts only, so these figures are theirs, not the whole business's.")}
        </p>
      ) : null}

      {/* B5: what is owed by days past due is one bar, and the three figures that add up sit in one strip; with nothing owed there is nothing to draw. */}
      {aging.rows.length > 0 ? (
        <div className="space-y-4">
          <AgingBar
            data-testid="aging-totals"
            label={tSafe("receivables.aging.byDays", "Owed by days past due")}
            segments={RECEIVABLE_BUCKETS.map((bucket) => ({
              id: bucket,
              label: bucketLabel(bucket),
              value: aging.totals.aging[bucket],
              text: money(aging.totals.aging[bucket]),
              family: BUCKET_FAMILY[bucket],
            }))}
          />
          <StatStrip>
            <StatStripCell
              label={tSafe("receivables.aging.owed", "Owed")}
              value={money(aging.totals.aging.total)}
              help={tSafe("receivables.aging.dueHint", "A sale is due on its day plus the customer's payment terms; a customer without terms owes on the day of the sale.")}
            />
            <StatStripCell label={tSafe("receivables.receipts.advance", "Advance")} value={money(aging.totals.advance)} tone={aging.totals.advance > 0 ? "sky" : undefined} />
            <StatStripCell label={tSafe("receivables.aging.net", "Owed after advances")} value={money(aging.totals.net)} strong />
          </StatStrip>
        </div>
      ) : null}

      <div className={cn("transition-opacity", pending && "opacity-60")} aria-busy={pending}>
        {pending ? (
          <p className="mb-2 flex items-center gap-2 text-small text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.aging.loading", "Loading…")}
          </p>
        ) : null}
        {aging.rows.length === 0 ? (
          <div className="rounded-card border border-border bg-card shadow-card">
            <EmptyState kind="empty" size="sm" icon={<HandCoins />} title={tSafe("receivables.aging.empty", "No customer owes anything, and no advance is waiting.")} />
          </div>
        ) : rows.length === 0 ? (
          <div className="rounded-card border border-border bg-card shadow-card">
            <EmptyState kind="filtered" size="sm" icon={<Search />} title={tSafe("receivables.aging.noMatch", "No customer matches")} />
          </div>
        ) : (
          <>
            {/* A wide screen: one row per customer, the totals at the foot. */}
            <div className="hidden md:block">
                <div data-testid="aging-table">
                  <ReportTable
                    rows={rows}
                    rowKey={(row) => row.customer.id}
                    columns={agingColumns}
                    // Searched by the page's own box over the cards; the totals are the bar's and the strip's above.
                    searchFrom={Number.POSITIVE_INFINITY}
                    emptyMessage={tSafe("receivables.aging.noMatch", "No customer matches")}
                  />
                </div>
            </div>

            {/* A phone: one card per customer. */}
            <ul className="space-y-2 md:hidden" data-testid="aging-cards">
              {rows.map((row) => (
                <li key={row.customer.id} className="rounded-card border border-border bg-card p-3 shadow-card">
                  <div className="flex items-start justify-between gap-2">
                    <CustomerCell row={row} />
                    <div className="text-end">
                      <p className="text-caption text-ink-3">{tSafe("receivables.aging.net", "Owed after advances")}</p>
                      <p className="font-semibold tabular-nums">{money(row.net)}</p>
                    </div>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-caption">
                    {RECEIVABLE_BUCKETS.filter((bucket) => row.aging[bucket] > 0).map((bucket) => (
                      <div key={bucket} className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{bucketLabel(bucket)}</dt>
                        <dd className={cn("tabular-nums", bucket === "over_90" && "text-status-danger-ink")}>{money(row.aging[bucket])}</dd>
                      </div>
                    ))}
                    {row.advance > 0 ? (
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{tSafe("receivables.receipts.advance", "Advance")}</dt>
                        <dd className="tabular-nums text-status-info-ink">{money(row.advance)}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {canReceive && row.aging.total > 0 ? (
                    <Button size="sm" variant="secondary" className="mt-2 w-full" asChild>
                      <Link href={`/accounting/receipts/new?customerId=${row.customer.id}`}>
                        <HandCoins className="me-1.5 h-4 w-4" />
                        {tSafe("receivables.receipts.new", "Receive payment")}
                      </Link>
                    </Button>
                  ) : null}
                  {canSend && row.net > 0 ? (
                    <div className="mt-2 flex justify-end">
                      <RowReminder row={row} delivery={delivery} />
                    </div>
                  ) : null}
                </li>
              ))}
              {!term ? (
                <li className="rounded-lg border bg-muted/40 p-3 text-sm">
                  <div className="flex items-center justify-between gap-2 font-medium">
                    <span>{tSafe("receivables.aging.total", "Total")}</span>
                    <span className="tabular-nums">{money(aging.totals.net)}</span>
                  </div>
                </li>
              ) : null}
            </ul>
          </>
        )}
      </div>
    </PageShell>
  );
}

function CustomerCell({ row }: { row: ReceivablesAgingRow }) {
  const { tSafe } = useReceivablesLabels();
  // Only the parts this customer has, one separator between each (an advance alone has no sales).
  const parts: ReactNode[] = [
    row.customer.phone || null,
    row.sales > 0 ? tSafe("receivables.aging.sales", "{count, plural, one {# sale} other {# sales}}", { count: row.sales }) : null,
    row.openingDues ? tSafe("receivables.aging.openingDues", "{count, plural, one {# opening due} other {# opening dues}}", { count: row.openingDues }) : null,
    row.oldestDay ? (
      <>
        {tSafe("receivables.aging.oldest", "oldest")} <DateCell date={`${row.oldestDay}T12:00:00`} format="medium" />
      </>
    ) : null,
  ].filter(Boolean);
  return (
    <div className="min-w-0">
      <Link href={`/customers/${row.customer.id}`} className="font-medium underline-offset-4 hover:underline">
        {row.customer.name || "—"}
      </Link>
      {parts.length ? (
        <p className="text-xs text-muted-foreground">
          {parts.map((part, index) => (
            <Fragment key={index}>
              {index ? " · " : null}
              {part}
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/** C2 item 4: a reminder of what the customer owes after advances at these branches, on the channels that reach them. */
function RowReminder({ row, delivery, iconOnly = false }: { row: ReceivablesAgingRow; delivery: CustomerDeliveryReady; iconOnly?: boolean }) {
  return (
    <SendReminderButton
      customer={{ id: row.customer.id, name: row.customer.name }}
      ready={delivery}
      contact={{ hasEmail: row.hasEmail, hasPhone: Boolean(row.customer.phone) }}
      owed={row.net}
      iconOnly={iconOnly}
    />
  );
}

function ReceiveLink({ customerId, name }: { customerId: string; name: string }) {
  const { tSafe } = useReceivablesLabels();
  const label = tSafe("receivables.aging.receiveFrom", "Receive payment from {name}", { name });
  return (
    <Button size="icon-sm" variant="ghost" asChild>
      <Link href={`/accounting/receipts/new?customerId=${customerId}`} aria-label={label} title={label}>
        <HandCoins className="h-4 w-4" />
      </Link>
    </Button>
  );
}
