"use client";

import { Fragment, useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { FileUp } from "@/components/icons/i/file-up";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Receipt } from "@/components/icons/i/receipt";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { OpeningDueImportDialog } from "@/components/receivables/opening-due-import-dialog";
import { SupplierPaymentRunDialog, type PaymentRunBranch } from "@/components/payables/supplier-payment-run-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { AGING_BUCKETS, type AgingAmounts, type AgingBucket } from "@/lib/accounting/aging";
import type { PayablesAging, PayablesAgingRow } from "@/lib/payables/statements";
import { cn } from "@/lib/utils";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";

/**
 * Accounting → Payables: what the business owes its suppliers today, by how
 * far past their due date the open bills are, less what it paid ahead and
 * what returns credited; the expenses recorded as not paid yet apart. The
 * strip of buckets is shared with a supplier's Statement tab.
 *
 * Money review gap 4: as of a past day too (`?asOf=`), the file as well.
 * Gap 3: someone who pays suppliers pays one from its row ("Pay": the
 * payment form, that supplier picked) or several at once (tick them, "Pay
 * selected": a payment run). Paying is offered on today's figures only.
 */

/** Rounded the way the money columns read (sums of rounded amounts drift in the last place). */
const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** A payable bucket's words: for payables "current" is not due yet, the others are days past due. */
export function usePayablesBucketLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useMemo(() => {
    const long: Record<AgingBucket, string> = {
      current: tSafe("payables.buckets.current", "Not due yet"),
      d1_30: tSafe("payables.buckets.d1_30", "1–30 days overdue"),
      d31_60: tSafe("payables.buckets.d31_60", "31–60 days overdue"),
      d61_90: tSafe("payables.buckets.d61_90", "61–90 days overdue"),
      over_90: tSafe("payables.buckets.over_90", "Over 90 days overdue"),
    };
    const short: Record<AgingBucket, string> = {
      current: tSafe("payables.bucketsShort.current", "Not due"),
      d1_30: tSafe("payables.bucketsShort.d1_30", "1–30"),
      d31_60: tSafe("payables.bucketsShort.d31_60", "31–60"),
      d61_90: tSafe("payables.bucketsShort.d61_90", "61–90"),
      over_90: tSafe("payables.bucketsShort.over_90", "90+"),
    };
    return { long, short };
  }, [tSafe]);
}

/** A business day ("2026-10-12") in the viewer's words, read as a calendar day (never shifted by a timezone). */
export function useDayFormat() {
  const locale = useLocale();
  return useCallback(
    (day: string | null) => {
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
      const [year, month, date] = day.split("-").map(Number);
      return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(year!, month! - 1, date!));
    },
    [locale],
  );
}

/** Open bills by bucket, then less advances and return credits: what is owed after both. */
export function PayablesAgingStrip({ aging, advance, credits }: { aging: AgingAmounts; advance: number; credits: number }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const labels = usePayablesBucketLabels();
  const money = useMoney();
  const net = round(aging.total - advance - credits);
  return (
    <div className="space-y-3" data-testid="payables-aging-strip">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {AGING_BUCKETS.map((bucket) => {
          const late = bucket !== "current" && aging[bucket] > 0;
          return (
            <div
              key={bucket}
              data-bucket={bucket}
              className={cn(
                "rounded-lg border p-3",
                late ? "border-status-danger-line bg-status-danger-soft/70" : "bg-card",
              )}
            >
              <p className="text-xs text-muted-foreground">{labels.long[bucket]}</p>
              <p className={cn("mt-1 font-semibold tabular-nums", late && "text-status-danger-ink")}>{money(aging[bucket])}</p>
            </div>
          );
        })}
      </div>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1 text-sm sm:ms-auto sm:max-w-sm">
        <dt className="text-muted-foreground">{tSafe("payables.strip.openBills", "Open bills")}</dt>
        <dd className="text-end tabular-nums">{money(aging.total)}</dd>
        {advance > 0 ? (
          <>
            <dt className="text-muted-foreground">{tSafe("payables.strip.lessAdvance", "Less advances paid")}</dt>
            <dd className="text-end tabular-nums">{money(-advance)}</dd>
          </>
        ) : null}
        {credits > 0 ? (
          <>
            <dt className="text-muted-foreground">{tSafe("payables.strip.lessCredits", "Less return credits")}</dt>
            <dd className="text-end tabular-nums">{money(-credits)}</dd>
          </>
        ) : null}
        <dt className="border-t pt-1 font-medium">{tSafe("payables.strip.net", "Net owed")}</dt>
        <dd className="border-t pt-1 text-end font-semibold tabular-nums" data-testid="payables-net">
          {money(net)}
        </dd>
      </dl>
    </div>
  );
}

/** Accounting → Payables (AP aging). */
export function PayablesAgingView({
  aging,
  locations,
  location,
  asOf = "",
  today,
  canImportOpening = false,
  pay = null,
}: {
  aging: PayablesAging;
  locations: Array<{ _id: string; name: string }>;
  location: string;
  /** The past day shown ("YYYY-MM-DD"); empty: today. */
  asOf?: string;
  /** The business's today: the picker reaches no further. */
  today?: string;
  /** `accounting.journal`: import suppliers' opening dues from a file. */
  canImportOpening?: boolean;
  /** `purchasing.pay`: the branches the viewer may pay from (null: no paying here). */
  pay?: { branches: PaymentRunBranch[] } | null;
}) {
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [running, setRunning] = useState(false);
  const tSafe = useFallbackTranslator(useTranslations());
  const labels = usePayablesBucketLabels();
  const money = useMoney();
  const dayText = useDayFormat();
  const router = useRouter();
  const pathname = usePathname();

  const totals = aging.totals;
  const overdue = round(totals.aging.total - totals.aging.current);
  const expenses = aging.expenses;
  const empty = aging.rows.length === 0 && expenses.count === 0;

  const go = (next: { location?: string; asOf?: string }) => {
    const params = new URLSearchParams();
    const branch = next.location ?? location;
    const day = next.asOf ?? asOf;
    if (branch) params.set("location", branch);
    // Today is the default: never written into the address.
    if (day && (!today || day < today)) params.set("asOf", day);
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  };
  const choose = (next: string) => go({ location: next });

  // Paying is offered on today's figures, for suppliers owed something.
  const canPay = Boolean(pay) && !asOf && (pay?.branches.length ?? 0) > 0;
  const payable = canPay ? aging.rows.filter((row) => row.net > 0) : [];
  const chosen = payable.filter((row) => selected.has(row.supplier.id));
  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const allChosen = payable.length > 0 && chosen.length === payable.length;
  const toggleAll = (on: boolean) => setSelected(on ? new Set(payable.map((row) => row.supplier.id)) : new Set());
  const payLink = (row: PayablesAgingRow) => (
    <Button asChild variant="secondary" size="sm" data-testid={`payables-pay-${row.supplier.id}`}>
      <Link href={`/purchases/payments/new?supplierId=${row.supplier.id}`}>
        <HandCoins className="me-1.5 h-4 w-4" aria-hidden />
        {tSafe("payables.pay.one", "Pay")}
      </Link>
    </Button>
  );

  const billsText = (row: PayablesAgingRow) =>
    [
      row.supplier.code,
      row.bills > 0 ? tSafe("payables.aging.billsCount", "{count, plural, one {# open bill} other {# open bills}}", { count: row.bills }) : null,
      row.openingDues ? tSafe("payables.aging.openingDues", "{count, plural, one {# opening due} other {# opening dues}}", { count: row.openingDues }) : null,
      row.oldestDueDay ? tSafe("payables.aging.oldestDue", "oldest due {day}", { day: dayText(row.oldestDueDay) }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const cell = (value: number, late = false) => (
    <span className={cn("tabular-nums", value === 0 ? "text-muted-foreground" : late && "text-status-danger-ink")}>
      {value === 0 ? "—" : money(value)}
    </span>
  );

  return (
    <PageShell data-testid="payables-aging">
      <PageHeader
        title={tSafe("payables.aging.title", "Payables")}
        description={tSafe("payables.aging.asOf", "What you owe suppliers as of {day}, by days past the due date", { day: dayText(aging.asOfDay) })}
        secondary={[
          <ExportButtons key="export" endpoint="/api/accounting/payables/aging/export" params={{ ...(location ? { location } : {}), ...(asOf ? { asOf } : {}) }} />,
          canImportOpening ? (
            <Button key="import" variant="secondary" onClick={() => setImporting(true)} data-testid="opening-due-import-open">
              <FileUp className="me-1.5 h-4 w-4" />
              {tSafe("openingDues.import.open", "Import opening dues")}
            </Button>
          ) : undefined,
        ]}
        primary={
          canPay ? (
            <Button onClick={() => setRunning(true)} disabled={chosen.length === 0} data-testid="payables-pay-selected">
              <HandCoins className="me-1.5 h-4 w-4" />
              {chosen.length > 0
                ? tSafe("payables.pay.selected", "Pay {count, plural, one {# supplier} other {# suppliers}}", { count: chosen.length })
                : tSafe("payables.pay.selectHint", "Tick suppliers to pay")}
            </Button>
          ) : undefined
        }
      />
      {canImportOpening ? (
        <OpeningDueImportDialog
          open={importing}
          onOpenChange={setImporting}
          partyType="supplier"
          branches={locations}
          today={aging.asOfDay}
          onFinished={() => router.refresh()}
        />
      ) : null}
      {canPay && pay ? (
        <SupplierPaymentRunDialog
          open={running}
          onOpenChange={setRunning}
          rows={chosen}
          branches={pay.branches}
          defaultBranch={location}
          today={today ?? aging.asOfDay}
          currency={aging.currency}
          onFinished={() => {
            setSelected(new Set());
            router.refresh();
          }}
        />
      ) : null}

      {/* B5: four figures in the one strip; what each means is behind its ⓘ. */}
      <StatStrip>
        <StatStripCell label={tSafe("payables.aging.stats.owed", "Owed")} value={money(totals.net)} help={tSafe("payables.aging.stats.owedHint", "Open bills and unpaid expenses, less advances and credits")} strong />
        <StatStripCell label={tSafe("payables.aging.stats.overdue", "Overdue")} value={money(overdue)} tone={overdue > 0 ? "rose" : undefined} help={tSafe("payables.aging.stats.overdueHint", "Past the due date")} />
        <StatStripCell label={tSafe("payables.aging.stats.notDue", "Not due yet")} value={money(totals.aging.current)} help={tSafe("payables.aging.stats.notDueHint", "Within the supplier's payment terms")} />
        <StatStripCell label={tSafe("payables.aging.stats.advances", "Advances and credits")} value={money(round(totals.advance + totals.credits))} tone={totals.advance + totals.credits > 0 ? "sky" : undefined} help={tSafe("payables.aging.stats.advancesHint", "Paid ahead, or credited by returns, not on a bill yet")} />
      </StatStrip>

      <Card>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            {locations.length > 1 ? (
              <div className="space-y-1.5 sm:w-64">
                <Label htmlFor="payables-branch">{tSafe("payables.aging.branch", "Branch")}</Label>
                <NativeSelect id="payables-branch" className="w-full" value={location} onChange={(event) => choose(event.target.value)}>
                  <option value="">{tSafe("payables.aging.allBranches", "All branches")}</option>
                  {locations.map((entry) => (
                    <option key={entry._id} value={entry._id}>
                      {entry.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
            <div className="space-y-1.5 sm:w-52">
              <Label htmlFor="payables-as-of">{tSafe("payables.aging.asOfLabel", "As of")}</Label>
              <DateField
                id="payables-as-of"
                value={asOf || aging.asOfDay}
                onChange={(day) => go({ asOf: day })}
                disableAfter={today ? new Date(`${today}T00:00:00`) : undefined}
              />
            </div>
            {asOf ? (
              <Button variant="ghost" size="sm" onClick={() => go({ asOf: "" })} data-testid="payables-as-of-today">
                {tSafe("payables.aging.backToToday", "Back to today")}
              </Button>
            ) : null}
          </div>
          {aging.scoped ? (
            <p className="text-sm text-muted-foreground">{tSafe("payables.aging.scoped", "Your branches' bills and payments only.")}</p>
          ) : null}
        </CardContent>
      </Card>
      {asOf && pay ? (
        <p className="text-sm text-muted-foreground" data-testid="payables-past-note">
          {tSafe("payables.pay.pastDay", "A past day's figures: go back to today to pay suppliers.")}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("payables.aging.bySupplier", "By supplier")}</CardTitle>
          <CardDescription>
            {tSafe(
              "payables.aging.bySupplierHint",
              "Open bills by days past their due date, less what each supplier holds of yours. Unpaid expenses age from their date.",
            )}
          </CardDescription>
        </CardHeader>
        {empty ? (
          <CardContent>
            <p className="py-6 text-center text-small text-ink-3">{tSafe("payables.aging.empty", "Nothing is owed to suppliers.")}</p>
          </CardContent>
        ) : (
          <>
            {/* Phone: one block per supplier. */}
            <CardContent className="p-0 md:hidden">
              <ul className="divide-y divide-border border-t border-border" data-testid="payables-aging-list">
                {aging.rows.map((row) => (
                  <li key={row.supplier.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2">
                        {canPay && row.net > 0 ? (
                          <Checkbox
                            className="mt-0.5"
                            checked={selected.has(row.supplier.id)}
                            onCheckedChange={(on) => toggle(row.supplier.id, on === true)}
                            aria-label={tSafe("payables.pay.choose", "Choose {supplier}", { supplier: row.supplier.name })}
                          />
                        ) : null}
                        <div className="min-w-0">
                          <Link href={`/suppliers/${row.supplier.id}`} className="font-medium hover:underline">
                            {row.supplier.name}
                          </Link>
                          <p className="text-xs text-muted-foreground">{billsText(row)}</p>
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold tabular-nums">{money(row.net)}</span>
                    </div>
                    <BucketList aging={row.aging} advance={row.advance} credits={row.credits} />
                    {canPay && row.net > 0 ? <div className="mt-2 flex justify-end">{payLink(row)}</div> : null}
                  </li>
                ))}
                {expenses.count > 0 ? (
                  <li className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link href="/accounting/expenses?payment=unpaid" className="inline-flex items-center gap-1.5 font-medium hover:underline">
                          <Receipt className="h-4 w-4 text-ink-3" aria-hidden />
                          {tSafe("payables.aging.unpaidExpenses", "Unpaid expenses")}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {tSafe("payables.aging.expensesCount", "{count, plural, one {# expense} other {# expenses}} not paid yet", { count: expenses.count })}
                        </p>
                      </div>
                      <span className="shrink-0 font-semibold tabular-nums">{money(expenses.aging.total)}</span>
                    </div>
                    <BucketList aging={expenses.aging} advance={0} credits={0} />
                  </li>
                ) : null}
                <li className="flex items-center justify-between gap-3 bg-subtle px-4 py-3 font-medium">
                  <span>{tSafe("payables.aging.total", "Total")}</span>
                  <span className="tabular-nums">{money(totals.net)}</span>
                </li>
              </ul>
            </CardContent>

            {/* Tablet and up: the full table. */}
            <CardContent className="hidden md:block">
              <TableFrame bare tableClassName="min-w-[760px]" data-testid="payables-aging-table">
                <TableHeader>
                  <TableRow>
                    {canPay ? (
                      <TableHead className="w-10">
                        {payable.length > 0 ? (
                          <Checkbox
                            checked={allChosen}
                            indeterminate={chosen.length > 0 && !allChosen}
                            onCheckedChange={(on) => toggleAll(on === true)}
                            aria-label={tSafe("payables.pay.chooseAll", "Choose every supplier owed something")}
                            data-testid="payables-choose-all"
                          />
                        ) : null}
                      </TableHead>
                    ) : null}
                    <TableHead>{tSafe("payables.aging.supplier", "Supplier")}</TableHead>
                    {AGING_BUCKETS.map((bucket) => (
                      <TableHead key={bucket} className="text-end" title={labels.long[bucket]}>
                        {labels.short[bucket]}
                      </TableHead>
                    ))}
                    <TableHead className="text-end">{tSafe("payables.aging.advance", "Advance")}</TableHead>
                    <TableHead className="text-end">{tSafe("payables.aging.credits", "Credits")}</TableHead>
                    <TableHead className="text-end">{tSafe("payables.aging.net", "Net owed")}</TableHead>
                    {canPay ? <TableHead aria-label={tSafe("payables.pay.one", "Pay")} /> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {aging.rows.map((row) => (
                    <TableRow key={row.supplier.id} data-testid={`payables-row-${row.supplier.id}`}>
                      {canPay ? (
                        <TableCell>
                          {row.net > 0 ? (
                            <Checkbox
                              checked={selected.has(row.supplier.id)}
                              onCheckedChange={(on) => toggle(row.supplier.id, on === true)}
                              aria-label={tSafe("payables.pay.choose", "Choose {supplier}", { supplier: row.supplier.name })}
                            />
                          ) : null}
                        </TableCell>
                      ) : null}
                      <TableCell>
                        <Link href={`/suppliers/${row.supplier.id}`} className="font-medium hover:underline">
                          {row.supplier.name}
                        </Link>
                        <p className="text-xs text-muted-foreground">{billsText(row)}</p>
                      </TableCell>
                      {AGING_BUCKETS.map((bucket) => (
                        <TableCell key={bucket} className="text-end">
                          {cell(row.aging[bucket], bucket !== "current")}
                        </TableCell>
                      ))}
                      <TableCell className="text-end">{cell(row.advance === 0 ? 0 : -row.advance)}</TableCell>
                      <TableCell className="text-end">{cell(row.credits === 0 ? 0 : -row.credits)}</TableCell>
                      <TableCell className="text-end font-medium tabular-nums">{money(row.net)}</TableCell>
                      {canPay ? <TableCell className="text-end">{row.net > 0 ? payLink(row) : null}</TableCell> : null}
                    </TableRow>
                  ))}
                  {expenses.count > 0 ? (
                    <TableRow data-testid="payables-row-expenses">
                      {canPay ? <TableCell /> : null}
                      <TableCell>
                        <Link href="/accounting/expenses?payment=unpaid" className="inline-flex items-center gap-1.5 font-medium hover:underline">
                          <Receipt className="h-4 w-4 text-ink-3" aria-hidden />
                          {tSafe("payables.aging.unpaidExpenses", "Unpaid expenses")}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {tSafe("payables.aging.expensesCount", "{count, plural, one {# expense} other {# expenses}} not paid yet", { count: expenses.count })}
                        </p>
                      </TableCell>
                      {AGING_BUCKETS.map((bucket) => (
                        <TableCell key={bucket} className="text-end">
                          {cell(expenses.aging[bucket], bucket !== "current")}
                        </TableCell>
                      ))}
                      <TableCell className="text-end">{cell(0)}</TableCell>
                      <TableCell className="text-end">{cell(0)}</TableCell>
                      <TableCell className="text-end font-medium tabular-nums">{money(expenses.aging.total)}</TableCell>
                      {canPay ? <TableCell /> : null}
                    </TableRow>
                  ) : null}
                </TableBody>
                <tfoot>
                  <TableRow className={TOTAL_ROW}>
                    {canPay ? <TableCell /> : null}
                    <TableCell>{tSafe("payables.aging.total", "Total")}</TableCell>
                    {AGING_BUCKETS.map((bucket) => (
                      <TableCell key={bucket} className="text-end tabular-nums">
                        {money(totals.aging[bucket])}
                      </TableCell>
                    ))}
                    <TableCell className="text-end tabular-nums">{money(totals.advance === 0 ? 0 : -totals.advance)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(totals.credits === 0 ? 0 : -totals.credits)}</TableCell>
                    <TableCell className="text-end tabular-nums" data-testid="payables-total-net">
                      {money(totals.net)}
                    </TableCell>
                    {canPay ? <TableCell /> : null}
                  </TableRow>
                </tfoot>
              </TableFrame>
            </CardContent>
          </>
        )}
      </Card>
    </PageShell>
  );
}

/** A phone row's buckets, the ones with something in them. */
function BucketList({ aging, advance, credits }: { aging: AgingAmounts; advance: number; credits: number }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const labels = usePayablesBucketLabels();
  const money = useMoney();
  const filled = AGING_BUCKETS.filter((bucket) => aging[bucket] !== 0);
  if (filled.length === 0 && advance === 0 && credits === 0) return null;
  return (
    <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 text-caption">
      {filled.map((bucket) => (
        <Fragment key={bucket}>
          <dt className="text-muted-foreground">{labels.long[bucket]}</dt>
          <dd className={cn("text-end tabular-nums", bucket !== "current" && "text-status-danger-ink")}>{money(aging[bucket])}</dd>
        </Fragment>
      ))}
      {advance > 0 ? (
        <>
          <dt className="text-muted-foreground">{tSafe("payables.strip.lessAdvance", "Less advances paid")}</dt>
          <dd className="text-end tabular-nums">{money(-advance)}</dd>
        </>
      ) : null}
      {credits > 0 ? (
        <>
          <dt className="text-muted-foreground">{tSafe("payables.strip.lessCredits", "Less return credits")}</dt>
          <dd className="text-end tabular-nums">{money(-credits)}</dd>
        </>
      ) : null}
    </dl>
  );
}
