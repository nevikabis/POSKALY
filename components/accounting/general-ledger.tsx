"use client";

import { useMemo, useState } from "react";
import { BookOpen } from "@/components/icons/i/book-open";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { ExternalLink } from "@/components/icons/i/external-link";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { dashboardDayPresets, PeriodPicker, presetOfDays } from "@/components/common/period-picker";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import type { GeneralLedger } from "@/lib/accounting/journal-read";
import { sourceHref } from "@/lib/accounting/source-links";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";

interface PickableAccount {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
  isSystem: boolean;
}

/**
 * Accounting → General ledger: one account's lines in a period, oldest
 * first, from the balance it carried in to the one it carries out; each
 * line opens its journal and the document behind it. A period is shown as
 * soon as it is picked, with the account and branch as they stand; "Show"
 * sends a change to those.
 */
export function GeneralLedgerView({
  accounts,
  locations,
  ledger,
  query,
  today,
}: {
  accounts: PickableAccount[];
  locations: Array<{ _id: string; name: string }>;
  ledger: GeneralLedger | null;
  query: { account: string; from: string; to: string; location: string };
  /** The business day now. */
  today: string;
}) {
  const { tSafe, accountName, sourceLabel } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const pathname = usePathname();
  const [draft, setDraft] = useState(query);

  const options = useMemo(
    () => accounts.map((account) => ({ value: account.id, label: `${account.code} · ${accountName(account)}`, keywords: account.name })),
    [accountName, accounts],
  );
  const locationName = useMemo(() => new Map(locations.map((location) => [location._id, location.name])), [locations]);
  // "All time" runs to today: the page reads a `to` with no `from` as every line up to that day.
  const periods = useMemo(
    () => dashboardDayPresets(today, tSafe).map((preset) => (preset.from ? preset : { ...preset, to: today })),
    [today, tSafe],
  );

  const go = (next: typeof query, page?: number) => {
    const params = new URLSearchParams();
    if (next.account) params.set("account", next.account);
    if (next.from) params.set("from", next.from);
    if (next.to) params.set("to", next.to);
    if (next.location) params.set("location", next.location);
    if (page && page > 1) params.set("page", String(page));
    router.push(`${pathname}?${params.toString()}`);
  };

  const title = ledger ? `${ledger.account.code} · ${accountName(ledger.account)}` : tSafe("accounting.ledger.title", "General ledger");
  // The file carries every line of the period shown, not the page.
  const exportQuery = useMemo(
    () =>
      ledger
        ? {
            account: ledger.account.id,
            ...(ledger.from ? { from: ledger.from } : {}),
            ...(ledger.to ? { to: ledger.to } : {}),
            ...(query.location ? { location: query.location } : {}),
          }
        : null,
    [ledger, query.location],
  );

  return (
    <PageShell data-testid="general-ledger">
      <PageHeader
        title={title}
        description={ledger ? tSafe("accounting.ledger.title", "General ledger") : undefined}
        actions={exportQuery ? <ExportButtons endpoint="/api/accounting/ledger" params={exportQuery} /> : undefined}
      />

      <ReportToolbar label={tSafe("accounting.statements.period", "Period")}>
        <SearchableSelect
          options={options}
          value={draft.account}
          onValueChange={(value) => setDraft({ ...draft, account: value })}
          placeholder={tSafe("accounting.manual.pickAccount", "Choose an account")}
          searchPlaceholder={tSafe("accounting.manual.searchAccount", "Search by code or name")}
          ariaLabel={tSafe("accounting.journal.account", "Account")}
          className="h-8 w-64 max-w-full rounded-full text-small"
        />
        <PeriodPicker
          presets={periods}
          activePresetId={presetOfDays(periods, query)?.id}
          value={query}
          today={today}
          align="start"
          onSelectPreset={(preset) => go({ ...draft, from: preset.from, to: preset.to })}
          onApplyRange={(range) => go({ ...draft, ...range })}
        />
        {locations.length > 0 ? (
          <ReportChoice
            label={tSafe("accounting.journals.branch", "Branch")}
            value={draft.location}
            options={[
              { value: "", label: tSafe("accounting.journals.allBranches", "All branches") },
              ...locations.map((location) => ({ value: location._id, label: location.name })),
            ]}
            onChange={(location) => setDraft({ ...draft, location })}
          />
        ) : null}
        {/* The account and the branch are held until Show sends them; a period applies at once. */}
        <Button type="button" variant="outline" size="sm" onClick={() => go(draft)} disabled={!draft.account}>
          {tSafe("accounting.ledger.show", "Show")}
        </Button>
      </ReportToolbar>

      {!ledger ? (
        <div className="rounded-card border border-border bg-card shadow-card" data-testid="ledger-pick">
          <EmptyState kind="empty" size="sm" icon={<BookOpen />} title={tSafe("accounting.ledger.pick", "Choose an account to see its lines.")} />
        </div>
      ) : (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <CardTitle>
              {ledger.from || ledger.to
                ? tSafe("accounting.ledger.period", "{from} to {to}", { from: ledger.from ?? "…", to: ledger.to ?? "…" })
                : tSafe("accounting.ledger.allTime", "All time")}
            </CardTitle>
            <span className="text-small text-ink-3">
              {tSafe("accounting.ledger.count", "{count, plural, one {# line} other {# lines}}", { count: ledger.total })}
            </span>
          </CardHeader>
          <CardContent>
            <TableFrame bare data-testid="ledger-lines">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[110px]">{tSafe("accounting.journals.date", "Date")}</TableHead>
                  <TableHead>{tSafe("accounting.ledger.entry", "Entry")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.journal.debit", "Debit")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.journal.credit", "Credit")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.accounts.balance", "Balance")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="bg-subtle">
                  <TableCell colSpan={4}>
                    {tSafe("accounting.ledger.opening", "Brought forward")}
                  </TableCell>
                  <TableCell className="text-end font-medium tabular-nums">{money(ledger.opening)}</TableCell>
                </TableRow>
                {ledger.rows.map((row, index) => {
                  const document = row.source.kind === "manual" ? null : sourceHref(row.source, { type: row.partyType, id: row.partyId });
                  return (
                    <TableRow key={`${row.journalId}-${index}`}>
                      <TableCell className="align-top">{row.day}</TableCell>
                      <TableCell className="align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link href={`/accounting/journals/${row.journalId}`} className="font-mono text-caption text-action-ink hover:underline">
                            {row.number}
                          </Link>
                          {document ? (
                            <Link href={document} className="inline-flex items-center gap-1 text-caption text-ink-3 hover:underline">
                              {sourceLabel(row.source.kind)} {row.source.ref ?? ""}
                              <ExternalLink className="h-3 w-3" aria-hidden />
                            </Link>
                          ) : (
                            <span className="text-caption text-ink-3">{sourceLabel(row.source.kind)}</span>
                          )}
                        </div>
                        <div className="text-caption text-ink-3">
                          {[row.lineMemo || row.memo, row.locationId ? locationName.get(row.locationId) : null].filter(Boolean).join(" · ")}
                        </div>
                      </TableCell>
                      <TableCell className="text-end align-top tabular-nums">{money(row.debit, { blankZero: true })}</TableCell>
                      <TableCell className="text-end align-top tabular-nums">{money(row.credit, { blankZero: true })}</TableCell>
                      <TableCell className="text-end align-top tabular-nums">{money(row.balance)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
              <tfoot>
                <TableRow className={TOTAL_ROW}>
                  <TableCell colSpan={2}>
                    {tSafe("accounting.ledger.closing", "Carried forward")}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{money(ledger.totals.debit)}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(ledger.totals.credit)}</TableCell>
                  <TableCell className="text-end tabular-nums">{money(ledger.closing)}</TableCell>
                </TableRow>
              </tfoot>
            </TableFrame>
            {ledger.totalPages > 1 ? (
              <div className="flex items-center justify-end gap-2 px-4 py-3 text-small">
                <Button type="button" variant="secondary" size="sm" disabled={ledger.page <= 1} onClick={() => go(query, ledger.page - 1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span>{tSafe("accounting.ledger.page", "Page {page} of {pages}", { page: ledger.page, pages: ledger.totalPages })}</span>
                <Button type="button" variant="secondary" size="sm" disabled={ledger.page >= ledger.totalPages} onClick={() => go(query, ledger.page + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}
