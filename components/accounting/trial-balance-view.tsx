"use client";

import { useMemo, useState } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { useDayFormat } from "@/components/payables/payables-aging";
import { ExportButtons } from "@/components/accounting/statements/statement-ui";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import type { TrialBalance } from "@/lib/accounting/trial-balance";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";

/**
 * Accounting → Trial balance: every account's net balance as of a day, on
 * its debit or credit side; the two columns must be equal. By branch, each
 * branch's accounts apart.
 */
export function TrialBalanceView({
  trialBalance,
  locations,
  query,
  wholeBusiness,
}: {
  trialBalance: TrialBalance;
  locations: Array<{ _id: string; name: string }>;
  query: { asOf: string; location: string; byLocation: boolean };
  /** The viewer sees every branch: only then must the columns be equal. */
  wholeBusiness: boolean;
}) {
  const { tSafe, accountName, typeLabel } = useAccountingLabels();
  const money = useMoney();
  const dayText = useDayFormat();
  const router = useRouter();
  const pathname = usePathname();
  const [draft, setDraft] = useState(query);
  const locationName = useMemo(() => new Map(locations.map((location) => [location._id, location.name])), [locations]);

  const go = () => {
    const params = new URLSearchParams();
    if (draft.asOf) params.set("asOf", draft.asOf);
    if (draft.location) params.set("location", draft.location);
    if (draft.byLocation) params.set("byLocation", "1");
    router.push(`${pathname}?${params.toString()}`);
  };

  const rows = trialBalance.rows.map((row) => {
    const net = Math.round((row.debit - row.credit) * 1e6) / 1e6;
    return { ...row, netDebit: net > 0 ? net : 0, netCredit: net < 0 ? -net : 0 };
  });
  const branchGroups = [...new Set(rows.map((row) => row.locationId ?? ""))].map((id) => ({ id, rows: rows.filter((row) => (row.locationId ?? "") === id) }));
  const groups = query.byLocation && branchGroups.length > 0 ? branchGroups : [{ id: "all", rows }];
  // One branch's lines need not balance on their own (a journal across branches, a business-wide line).
  const partial = !wholeBusiness || Boolean(query.location) || query.byLocation;
  const netDebit = rows.reduce((sum, row) => sum + row.netDebit, 0);
  const netCredit = rows.reduce((sum, row) => sum + row.netCredit, 0);
  // The file is what the screen shows: the same day, branch and grouping.
  const exportQuery = useMemo(
    () => ({ asOf: query.asOf, ...(query.location ? { location: query.location } : {}), ...(query.byLocation ? { byLocation: "1" } : {}) }),
    [query.asOf, query.location, query.byLocation],
  );

  const groupTable = (group: (typeof groups)[number]) => (
    <TableFrame bare={query.byLocation}>
      <TableHeader>
        <TableRow>
          <TableHead className="hidden w-[90px] sm:table-cell">{tSafe("accounting.accounts.code", "Code")}</TableHead>
          <TableHead>{tSafe("accounting.journal.account", "Account")}</TableHead>
          <TableHead className="hidden md:table-cell">{tSafe("accounting.accounts.type", "Type")}</TableHead>
          <TableHead className="text-end">{tSafe("accounting.journal.debit", "Debit")}</TableHead>
          <TableHead className="text-end">{tSafe("accounting.journal.credit", "Credit")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {group.rows.map((row) => (
          <TableRow key={`${row.accountId}-${row.locationId ?? ""}`}>
            <TableCell className="hidden font-mono text-caption sm:table-cell">{row.code}</TableCell>
            <TableCell>
              <span className="block font-mono text-caption text-ink-3 sm:hidden">{row.code}</span>
              <Link
                href={`/accounting/ledger?account=${row.accountId}&to=${query.asOf}${query.byLocation && row.locationId ? `&location=${row.locationId}` : !query.byLocation && query.location ? `&location=${query.location}` : ""}`}
                className="hover:underline"
              >
                {accountName(row)}
              </Link>
            </TableCell>
            <TableCell className="hidden text-ink-3 md:table-cell">{typeLabel(row.type)}</TableCell>
            <TableCell className="text-end tabular-nums">{money(row.netDebit, { blankZero: true })}</TableCell>
            <TableCell className="text-end tabular-nums">{money(row.netCredit, { blankZero: true })}</TableCell>
          </TableRow>
        ))}
        {group.rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={5} className="py-8 text-center text-small text-ink-3">
              {tSafe("accounting.trialBalance.empty", "Nothing has been posted yet")}
            </TableCell>
          </TableRow>
        ) : null}
      </TableBody>
      {!query.byLocation ? (
        <tfoot>
          <TableRow className={TOTAL_ROW}>
            <TableCell className="hidden sm:table-cell" />
            <TableCell>{tSafe("accounting.journal.total", "Total")}</TableCell>
            <TableCell className="hidden md:table-cell" />
            <TableCell className="text-end tabular-nums">{money(netDebit)}</TableCell>
            <TableCell className="text-end tabular-nums">{money(netCredit)}</TableCell>
          </TableRow>
        </tfoot>
      ) : null}
    </TableFrame>
  );

  return (
    <PageShell data-testid="trial-balance">
      <PageHeader
        title={tSafe("accounting.trialBalance.title", "Trial balance")}
        description={tSafe("accounting.trialBalance.asOf", "As of {day}", { day: dayText(query.asOf) })}
        actions={<ExportButtons endpoint="/api/accounting/trial-balance" params={exportQuery} />}
        status={
          partial ? null : trialBalance.balanced ? (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-success-ink">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {tSafe("accounting.trialBalance.balanced", "Balanced")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-danger-ink">
              <XCircle className="h-4 w-4" aria-hidden />
              {tSafe("accounting.trialBalance.unbalanced", "Does not balance")}
            </span>
          )
        }
      />

      <ReportToolbar label={tSafe("accounting.trialBalance.asOfLabel", "As of")}>
        <div className="inline-flex items-center gap-2">
          <Label htmlFor="tb-as-of" className="whitespace-nowrap text-small text-ink-2">
            {tSafe("accounting.trialBalance.asOfLabel", "As of")}
          </Label>
          <DateField id="tb-as-of" value={draft.asOf} onChange={(asOf) => setDraft({ ...draft, asOf })} className="h-8 w-44" />
        </div>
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
        <label className="flex items-center gap-2 ps-1 text-small">
          <Switch checked={draft.byLocation} onCheckedChange={(byLocation) => setDraft({ ...draft, byLocation })} />
          {tSafe("accounting.trialBalance.byBranch", "Each branch apart")}
        </label>
        {/* The day, branch and grouping are held until Show sends them. */}
        <Button type="button" variant="outline" size="sm" onClick={go}>
          {tSafe("accounting.ledger.show", "Show")}
        </Button>
      </ReportToolbar>

      {groups.map((group) =>
        query.byLocation ? (
          <Card key={group.id}>
            <CardHeader>
              <CardTitle>
                {group.id === "all" ? tSafe("accounting.journals.allBranches", "All branches") : group.id ? locationName.get(group.id) ?? group.id : tSafe("accounting.manual.noBranch", "The whole business")}
              </CardTitle>
            </CardHeader>
            <CardContent>{groupTable(group)}</CardContent>
          </Card>
        ) : (
          <div key={group.id}>{groupTable(group)}</div>
        ),
      )}
    </PageShell>
  );
}
