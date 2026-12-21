"use client";

import { useMemo, useState } from "react";
import { generateId } from "@/components/catalog/option-helpers";
import { useLocale } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Lock } from "@/components/icons/i/lock";
import { LockOpen } from "@/components/icons/i/lock-open";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatusBadge } from "@/components/common/status-badge";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { CloseCheck } from "@/lib/accounting/periods";

export interface FiscalPeriodRow {
  id: string;
  label: string;
  fromDay: string;
  toDay: string;
  status: "closed" | "reopened";
  closedDay: string;
  closedBy: string | null;
  reopenedDay: string | null;
  reopenedBy: string | null;
  note: string | null;
  /** Null for a viewer limited to some branches: the snapshot is the whole business's. */
  snapshot: { income: number; expenses: number; net: number; journals: number } | null;
}

/** A completed financial year the server has made safe for this closer. */
export interface FiscalYearCloseOption {
  from: string;
  to: string;
  months: string[];
  openMonths: string[];
}

/**
 * Accounting → Fiscal periods: closing a finished month stops it moving —
 * a journal dated into it afterwards lands on the first open day, labelled
 * with this month. Nothing already posted changes. Only the latest close
 * can be reopened. Before a close the month is checked (G5): with postings
 * waiting or documents without their journal it closes only "anyway", with
 * a reason.
 */
export function FiscalPeriods({
  periods,
  closable,
  closedThrough,
  canClose,
  timezone,
  yearCloseOptions,
}: {
  periods: FiscalPeriodRow[];
  closable: string[];
  closedThrough: string | null;
  canClose: boolean;
  timezone: string;
  yearCloseOptions: FiscalYearCloseOption[];
}) {
  const { t, tSafe } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const locale = useLocale();
  const [picked, setPicked] = useState(closable[0] ?? "");
  const [pickedYearStart, setPickedYearStart] = useState(yearCloseOptions[0]?.from ?? "");
  // A refresh after a close moves the list on: a month no longer offered falls back to the first.
  const month = closable.includes(picked) ? picked : (closable[0] ?? "");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<null | { action: "close" } | { action: "reopen"; label: string } | { action: "year" }>(null);
  const [busy, setBusy] = useState(false);
  // What the month's checks found before it is closed; "loading" while they run.
  const [checks, setChecks] = useState<CloseCheck[] | "loading">([]);
  const [reasonMissing, setReasonMissing] = useState(false);
  const [yearFailure, setYearFailure] = useState<null | { month: string; checks: CloseCheck[]; message: string }>(null);
  const waiving = Array.isArray(checks) && checks.length > 0;

  const openClose = () => {
    setConfirm({ action: "close" });
    setReasonMissing(false);
    setChecks("loading");
    apiClient
      .get<{ checks: CloseCheck[] }>("/api/accounting/periods/checks", { query: { month } })
      .then((data) => setChecks(data.checks))
      .catch((error: unknown) => {
        // The close runs the checks again itself: a check that could not be read here does not block it.
        toast.error(describeApiError(error, tSafe("accounting.periods.failed", "That did not work")));
        setChecks([]);
      });
  };

  const checkText = (check: CloseCheck) => {
    switch (check.kind) {
      case "recoveries":
        return tSafe("accounting.periods.checks.recoveries", "{count, plural, one {# posting is waiting to be posted} other {# postings are waiting to be posted}}", { count: check.count ?? 0 });
      case "missing":
        return tSafe("accounting.periods.checks.missing", "{count, plural, one {# document dated in the month has no journal yet} other {# documents dated in the month have no journal yet}}", { count: check.count ?? 0 });
      case "unchecked":
        return tSafe("accounting.periods.checks.unchecked", "Not every document of the month could be checked in time");
      case "unbalanced":
        return tSafe("accounting.periods.checks.unbalanced", "The trial balance at the month's end does not balance");
    }
  };

  const monthName = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
    return (label: string) => format.format(new Date(`${label}-01T00:00:00Z`));
  }, [locale]);
  const financialYear = yearCloseOptions.find((year) => year.from === pickedYearStart) ?? yearCloseOptions[0] ?? null;
  const financialYearName = (year: Pick<FiscalYearCloseOption, "from" | "to">) => `${year.from} – ${year.to}`;
  const reportHref = (kind: "profit-and-loss" | "balance-sheet" | "trial-balance") => {
    if (!financialYear) return "#";
    const query = new URLSearchParams({ format: "pdf", locale });
    if (kind === "balance-sheet") query.set("asOf", financialYear.to);
    else {
      query.set("from", financialYear.from);
      query.set("to", financialYear.to);
    }
    return `/api/accounting/${kind === "trial-balance" ? "trial-balance" : `statements/${kind}`}?${query.toString()}`;
  };
  const openYearClose = () => {
    setYearFailure(null);
    setConfirm({ action: "year" });
  };
  const latest = periods.find((period) => period.status === "closed" && period.label === closedThrough);

  // The closes as every list is drawn (2026-10-27); only the latest close offers Reopen.
  const columns: DataTableColumn<FiscalPeriodRow>[] = [
    {
      id: "month",
      header: tSafe("accounting.periods.month", "Month"),
      cell: (period) => (
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{monthName(period.label)}</span>
            <StatusBadge
              domain="period"
              state={period.status}
              label={period.status === "closed" ? tSafe("accounting.periods.statusClosed", "Closed") : tSafe("accounting.periods.statusReopened", "Reopened")}
            />
          </div>
          <div className="text-caption text-ink-3">
            {tSafe("accounting.periods.closedBy", "Closed {when} by {who}", { when: period.closedDay, who: period.closedBy ?? "—" })}
            {period.reopenedDay ? ` · ${tSafe("accounting.periods.reopenedBy", "reopened {when} by {who}", { when: period.reopenedDay, who: period.reopenedBy ?? "—" })}` : ""}
          </div>
          {period.note ? <div className="text-caption text-ink-3">{period.note}</div> : null}
        </div>
      ),
    },
    {
      id: "covers",
      header: tSafe("accounting.periods.covers", "Covers"),
      cell: (period) => (
        <div className="text-ink-3">
          {period.fromDay} – {period.toDay}
          {period.snapshot ? (
            <div className="text-caption">{tSafe("accounting.periods.journals", "{count, plural, one {# journal} other {# journals}}", { count: period.snapshot.journals })}</div>
          ) : null}
        </div>
      ),
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    {
      id: "income",
      header: tSafe("accounting.periods.income", "Income"),
      cell: (period) => (period.snapshot ? money(period.snapshot.income) : "—"),
      className: "hidden text-end tabular-nums sm:table-cell",
      headerClassName: "hidden text-end sm:table-cell",
    },
    {
      id: "expenses",
      header: tSafe("accounting.periods.expenses", "Expenses"),
      cell: (period) => (period.snapshot ? money(period.snapshot.expenses) : "—"),
      className: "hidden text-end tabular-nums sm:table-cell",
      headerClassName: "hidden text-end sm:table-cell",
    },
    {
      id: "net",
      header: tSafe("accounting.periods.net", "Net"),
      cell: (period) => (period.snapshot ? money(period.snapshot.net) : "—"),
      className: "text-end font-medium tabular-nums",
      headerClassName: "text-end",
    },
  ];
  const rowActions = (period: FiscalPeriodRow): DataTableAction[] =>
    canClose && latest && latest.id === period.id
      ? [{ id: "reopen", label: tSafe("accounting.periods.reopen", "Reopen"), icon: <LockOpen className="size-4" />, disabled: busy, next: true, onClick: () => setConfirm({ action: "reopen", label: period.label }) }]
      : [];

  const run = async () => {
    if (!confirm || checks === "loading") return;
    if (confirm.action === "close" && waiving && !note.trim()) {
      setReasonMissing(true);
      return;
    }
    setBusy(true);
    try {
      if (confirm.action === "close") {
        await apiClient.post(
          "/api/accounting/periods",
          { month, note: note.trim() || null, ...(waiving ? { closeAnyway: true } : {}) },
          { headers: { "Idempotency-Key": `close-${month}-${generateId()}` } },
        );
        toast.success(tSafe("accounting.periods.closed", "{month} is closed", { month: monthName(month) }));
        setNote("");
      } else if (confirm.action === "reopen") {
        await apiClient.post(`/api/accounting/periods/${confirm.label}/reopen`, {});
        toast.success(tSafe("accounting.periods.reopened", "{month} is open again", { month: monthName(confirm.label) }));
      } else if (financialYear) {
        const answer = await apiClient.post<{ closed: string[] }>(
          "/api/accounting/periods/year-close",
          { fiscalYearStart: financialYear.from },
          { headers: { "Idempotency-Key": `year-close-${financialYear.from}-${generateId()}` } },
        );
        toast.success(
          tSafe("accounting.yearClose.closed", "{year} is closed", { year: financialYearName(financialYear) }),
          answer.closed.length > 0
            ? { description: tSafe("accounting.yearClose.closedMonths", "{count, plural, one {# month was locked} other {# months were locked}}", { count: answer.closed.length }) }
            : undefined,
        );
      }
      router.refresh();
      setConfirm(null);
    } catch (error) {
      // Something turned up since the checks were read: show it, and keep the dialog for a reason.
      const found = error instanceof ApiClientError && error.code === "CLOSE_CHECKS" ? (error.details?.checks as CloseCheck[] | undefined) : undefined;
      if (confirm.action === "close" && found?.length) {
        setChecks(found);
      } else if (
        confirm.action === "year" &&
        error instanceof ApiClientError &&
        typeof error.details?.month === "string"
      ) {
        setYearFailure({
          month: error.details.month,
          checks: Array.isArray(error.details?.checks) ? (error.details.checks as CloseCheck[]) : [],
          message: describeApiError(error, tSafe("accounting.periods.failed", "That did not work")),
        });
      } else {
        toast.error(describeApiError(error, tSafe("accounting.periods.failed", "That did not work")));
        setConfirm(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell data-testid="fiscal-periods">
      <PageHeader
        title={tSafe("accounting.periods.title", "Fiscal periods")}
        description={
          closedThrough
            ? tSafe("accounting.periods.closedThrough", "The books are closed through {month}.", { month: monthName(closedThrough) })
            : tSafe("accounting.periods.nothingClosed", "No period is closed yet.")
        }
      />

      {canClose ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("accounting.periods.closeTitle", "Close a month")}</CardTitle>
            <CardDescription>
              {tSafe(
                "accounting.periods.closeHint",
                "Closing a month closes everything up to its last day ({timezone} time). Journals dated into it later are posted on the first open day, marked with the month they belong to.",
                { timezone },
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-[220px_minmax(0,1fr)_auto] sm:items-end">
            {closable.length === 0 ? (
              <p className="text-small text-ink-2 sm:col-span-3">{tSafe("accounting.periods.noneToClose", "Every finished month is closed.")}</p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="period-month">{tSafe("accounting.periods.month", "Month")}</Label>
                  <NativeSelect id="period-month" value={month} onChange={(event) => setPicked(event.target.value)} disabled={busy}>
                    {closable.map((label) => (
                      <option key={label} value={label}>
                        {monthName(label)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="period-note">{tSafe("accounting.periods.noteOptional", "Note (optional)")}</Label>
                  <Input id="period-note" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} disabled={busy} />
                </div>
                <Button type="button" onClick={openClose} disabled={busy || !month}>
                  <Lock className="me-1.5 h-4 w-4" />
                  {tSafe("accounting.periods.closeMonth", "Close {month}", { month: month ? monthName(month) : "" })}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {canClose && financialYear ? (
        <Card data-testid="year-close">
          <CardHeader>
            <CardTitle>{tSafe("accounting.yearClose.title", "Close a financial year")}</CardTitle>
            <CardDescription>
              {tSafe(
                "accounting.yearClose.hint",
                "Lock every open month in a completed financial year, oldest first. If one month cannot close, the run stops there. No closing journal is written.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="financial-year">{tSafe("accounting.yearClose.financialYear", "Financial year")}</Label>
                <NativeSelect id="financial-year" value={financialYear.from} onChange={(event) => setPickedYearStart(event.target.value)} disabled={busy}>
                  {yearCloseOptions.map((year) => (
                    <option key={year.from} value={year.from}>
                      {financialYearName(year)}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-caption text-ink-3">
                  {financialYear.openMonths.length > 0
                    ? tSafe("accounting.yearClose.openMonths", "{count, plural, one {# open month will be locked} other {# open months will be locked}}", { count: financialYear.openMonths.length })
                    : tSafe("accounting.yearClose.alreadyClosed", "Every month in this financial year is already closed.")}
                </p>
              </div>
              <Button type="button" onClick={openYearClose} disabled={busy || financialYear.openMonths.length === 0}>
                <Lock className="me-1.5 h-4 w-4" />
                {tSafe("accounting.yearClose.close", "Close the year")}
              </Button>
            </div>
            <div className="border-t border-border pt-4">
              <p className="mb-2 text-small font-medium">{tSafe("accounting.yearClose.pdfTitle", "Year-end PDFs")}</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="secondary" size="sm">
                  <a href={reportHref("profit-and-loss")}>
                    <Download aria-hidden />
                    {tSafe("accounting.yearClose.profitAndLoss", "Profit and loss")}
                  </a>
                </Button>
                <Button asChild variant="secondary" size="sm">
                  <a href={reportHref("balance-sheet")}>
                    <Download aria-hidden />
                    {tSafe("accounting.yearClose.balanceSheet", "Balance sheet")}
                  </a>
                </Button>
                <Button asChild variant="secondary" size="sm">
                  <a href={reportHref("trial-balance")}>
                    <Download aria-hidden />
                    {tSafe("accounting.yearClose.trialBalance", "Trial balance")}
                  </a>
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3" data-testid="periods-table">
        <h2 className="text-title-3 text-ink">{tSafe("accounting.periods.history", "Closes")}</h2>
        <DataTable
          data={periods}
          columns={columns}
          keyField="id"
          rowActions={rowActions}
          rowActionsHeader=""
          emptyMessage={tSafe("accounting.periods.empty", "No month has been closed")}
        />
      </section>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? null : setConfirm(null))}
        onConfirm={() => void run()}
        loading={busy || (confirm?.action === "close" && checks === "loading")}
        title={
          confirm?.action === "reopen"
            ? tSafe("accounting.periods.reopenTitle", "Reopen {month}?", { month: monthName(confirm.label) })
            : confirm?.action === "year"
              ? tSafe("accounting.yearClose.confirmTitle", "Close {year}?", { year: financialYear ? financialYearName(financialYear) : "" })
            : tSafe("accounting.periods.closeConfirmTitle", "Close {month}?", { month: month ? monthName(month) : "" })
        }
        description={
          confirm?.action === "reopen"
            ? tSafe("accounting.periods.reopenBody", "Journals can be dated into it again. Journals moved out of it while it was closed stay where they were posted.")
            : confirm?.action === "year"
              ? tSafe("accounting.yearClose.confirmBody", "Each open month is checked and locked in order. The process stops at the first month that needs attention, and does not create a closing journal.")
            : tSafe("accounting.periods.closeBody", "Its figures are kept as they are now. Anything dated into it afterwards is posted on the first open day instead.")
        }
        confirmText={
          confirm?.action === "reopen"
            ? tSafe("accounting.periods.reopen", "Reopen")
            : confirm?.action === "year"
              ? tSafe("accounting.yearClose.close", "Close the year")
            : waiving
              ? tSafe("accounting.periods.closeAnyway", "Close anyway")
              : tSafe("accounting.periods.close", "Close")
        }
        cancelText={t("common.cancel")}
      >
        {confirm?.action === "year" ? (
          yearFailure ? (
            <div className="space-y-3 text-small" data-testid="year-close-failure">
              <div role="alert" className="rounded-control border border-status-warning-line bg-status-warning-soft p-3 text-status-warning-ink">
                <p className="font-medium">
                  {tSafe("accounting.yearClose.stopped", "Stopped at {month}.", { month: monthName(yearFailure.month) })}
                </p>
                {yearFailure.checks.length === 0 ? <p className="mt-2">{yearFailure.message}</p> : null}
                {yearFailure.checks.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-1 ps-5">
                    {yearFailure.checks.map((check) => (
                      <li key={check.kind}>{checkText(check)}</li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-2">{tSafe("accounting.yearClose.stoppedHint", "Fix that month, then try again. Earlier months that closed remain locked.")}</p>
              </div>
            </div>
          ) : null
        ) : confirm?.action !== "close" ? null : checks === "loading" ? (
          <p className="text-small text-ink-2" role="status">
            {tSafe("accounting.periods.checking", "Checking the month…")}
          </p>
        ) : waiving ? (
          <div className="space-y-3 text-small" data-testid="close-checks">
            <div role="alert" className="rounded-control border border-status-warning-line bg-status-warning-soft p-3 text-status-warning-ink">
              <ul className="list-disc space-y-1 ps-5">
                {checks.map((check) => (
                  <li key={check.kind}>{checkText(check)}</li>
                ))}
              </ul>
              <p className="mt-2">
                {tSafe(
                  "accounting.periods.checksHint",
                  "Anything posted for this month after the close lands in the next open month instead, so the month would not include it. Fix these first, or close it anyway and say why.",
                )}
              </p>
              <Link href="/accounting/reliability" className="mt-1 inline-block text-caption font-medium underline underline-offset-4">
                {tSafe("accounting.reliability.title", "Books check")}
              </Link>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="close-reason">{tSafe("accounting.periods.reason", "Why close it anyway?")}</Label>
              <Textarea
                id="close-reason"
                rows={2}
                maxLength={500}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  setReasonMissing(false);
                }}
                aria-invalid={reasonMissing}
                aria-describedby={reasonMissing ? "close-reason-error" : undefined}
                disabled={busy}
              />
              {reasonMissing ? (
                <p id="close-reason-error" className="text-caption text-status-danger-ink">
                  {tSafe("accounting.periods.reasonRequired", "Say why the month is closed anyway")}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </ConfirmDialog>
    </PageShell>
  );
}
