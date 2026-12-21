"use client";

import { useState } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { ReportChoice, ReportToolbar } from "@/components/common/report-toolbar";
import { Label } from "@/components/ui/label";
import { DateField } from "@/components/ui/date-field";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import type { BalanceSheet } from "@/lib/accounting/statements/statements";
import { AS_OF_PRESETS, type AsOfPreset, type StatementView } from "@/lib/accounting/statements/statement-period";
import { STATEMENT_VIEW_OPTIONS } from "@/lib/accounting/statements/statement-columns";
import {
  AccountRow,
  ExportButtons,
  HeadingRow,
  LayoutHeadCells,
  PartialNote,
  SumRow,
  useLayout,
  useMoney,
  useStatementText,
} from "@/components/accounting/statements/statement-ui";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

export interface BalanceSheetQuery {
  preset: AsOfPreset | "custom";
  asOf: string;
  location: string;
  view: StatementView;
}

/**
 * Accounting → Statements → Balance sheet: assets by kind, liabilities by
 * kind, equity (the equity accounts, earlier years' result and this
 * financial year's), as of a day, alone or beside the same day a month or a
 * year earlier. For the whole business the two sides are equal to the cent;
 * the header says so.
 */
export function BalanceSheetView({
  bs,
  locations,
  query,
}: {
  bs: BalanceSheet;
  locations: Array<{ _id: string; name: string }>;
  query: BalanceSheetQuery;
}) {
  const { text, day, subtype } = useStatementText();
  const money = useMoney();
  const router = useRouter();
  const pathname = usePathname();
  const [draft, setDraft] = useState(query);
  const layout = useLayout(bs.layout, bs.currency);
  const span = 2 + (layout.split ? layout.heads.length : 1);
  const ledger = (accountId: string) => `/accounting/ledger?account=${accountId}&to=${bs.asOf}${bs.locationId ? `&location=${bs.locationId}` : ""}`;
  const amounts = (amount: number, byColumn?: Record<string, number | undefined>) => (layout.split ? layout.cells(amount, byColumn) : [money(amount)]);
  const figure = (pick: (figures: NonNullable<BalanceSheet["columns"]>[string]) => number) =>
    Object.fromEntries(Object.entries(bs.columns ?? {}).map(([column, figures]) => [column, pick(figures)]));

  const go = (next = draft) => {
    const params = new URLSearchParams();
    if (next.preset === "custom") params.set("asOf", next.asOf);
    else params.set("preset", next.preset);
    if (next.location) params.set("location", next.location);
    if (next.view !== "total") params.set("view", next.view);
    router.push(`${pathname}?${params.toString()}`);
  };
  const exportQuery: Record<string, string> = query.preset === "custom" ? { asOf: query.asOf } : { preset: query.preset };
  if (query.location) exportQuery.location = query.location;
  if (query.view !== "total") exportQuery.view = query.view;
  const viewLabel = (view: StatementView) =>
    view === "previous" || view === "last_year" ? text(`accounting.statements.bs.views.${view}`) : text(`accounting.statements.views.${view}`);

  const groups = (list: BalanceSheet["assets"]) =>
    list.flatMap((group) => [
      <TableRow key={`${group.subtype}-h`}>
        <TableCell className="hidden sm:table-cell" />
        <TableCell colSpan={span - 1} className="text-caption font-medium text-ink-3">
          {subtype(group.subtype)}
        </TableCell>
      </TableRow>,
      ...group.section.lines.map((line) => (
        <AccountRow key={line.accountId} line={{ ...line, depth: line.depth + 1 }} amounts={amounts(line.amount, line.byColumn)} ledgerHref={ledger(line.accountId)} />
      )),
    ]);

  return (
    <PageShell data-testid="balance-sheet">
      <PageHeader
        title={text("accounting.statements.bs.title")}
        description={`${text("accounting.statements.asOf")} ${day(bs.asOf)}`}
        status={
          bs.partial ? null : bs.balanced ? (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-success-ink">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {text("accounting.statements.bs.balanced")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-small font-medium text-status-danger-ink">
              <XCircle className="h-4 w-4" aria-hidden />
              {text("accounting.statements.bs.unbalanced", { amount: money(bs.difference) })}
            </span>
          )
        }
        actions={<ExportButtons endpoint="/api/accounting/statements/balance-sheet" params={exportQuery} />}
      />
      <ReportToolbar label={text("accounting.statements.asOf")}>
        <ReportChoice
          label={text("accounting.statements.asOf")}
          value={draft.preset}
          options={[
            ...AS_OF_PRESETS.map((preset) => ({ value: preset, label: text(`accounting.statements.asOfPresets.${preset}`) })),
            { value: "custom", label: text("accounting.statements.custom") },
          ]}
          onChange={(preset) => setDraft({ ...draft, preset: preset as BalanceSheetQuery["preset"] })}
        />
        {draft.preset === "custom" ? (
          <div className="inline-flex items-center gap-2">
            <Label htmlFor="bs-as-of" className="whitespace-nowrap text-small text-ink-2">
              {text("accounting.statements.asOf")}
            </Label>
            <DateField id="bs-as-of" value={draft.asOf} onChange={(asOf) => setDraft({ ...draft, asOf })} yearPicker className="h-8 w-44" />
          </div>
        ) : null}
        {locations.length > 0 ? (
          <ReportChoice
            label={text("accounting.statements.branch")}
            value={draft.location}
            options={[{ value: "", label: text("accounting.statements.allBranches") }, ...locations.map((location) => ({ value: location._id, label: location.name }))]}
            onChange={(location) => setDraft({ ...draft, location })}
          />
        ) : null}
        <ReportChoice
          label={text("accounting.statements.view")}
          value={draft.view}
          options={STATEMENT_VIEW_OPTIONS.balanceSheet.map((view) => ({ value: view, label: viewLabel(view) }))}
          onChange={(view) => go({ ...draft, view: view as StatementView })}
        />
        {/* The day and the branch are held until Show sends them; a column view applies at once. */}
        <Button type="button" variant="outline" size="sm" onClick={() => go()} data-testid="statement-show">
          {text("accounting.statements.show")}
        </Button>
      </ReportToolbar>
      <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-[90px] sm:table-cell">{text("accounting.statements.code")}</TableHead>
                <TableHead>{text("accounting.statements.account")}</TableHead>
                {layout.split ? (
                  <LayoutHeadCells heads={layout.heads} />
                ) : (
                  <TableHead className="text-end">{text("accounting.statements.amount")}</TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              <HeadingRow label={text("accounting.statements.bs.assets")} span={span} />
              {groups(bs.assets)}
              <SumRow label={text("accounting.statements.bs.totalAssets")} amounts={amounts(bs.totals.assets, figure((f) => f.totals.assets))} strong />
              <HeadingRow label={text("accounting.statements.bs.liabilities")} span={span} />
              {groups(bs.liabilities)}
              <SumRow label={text("accounting.statements.bs.totalLiabilities")} amounts={amounts(bs.totals.liabilities, figure((f) => f.totals.liabilities))} />
              <HeadingRow label={text("accounting.statements.bs.equity")} span={span} />
              {bs.equity.lines.map((line) => (
                <AccountRow key={line.accountId} line={line} amounts={amounts(line.amount, line.byColumn)} ledgerHref={ledger(line.accountId)} />
              ))}
              <AccountRow
                line={{ accountId: "retained", code: "", name: text("accounting.statements.bs.retainedEarnings"), systemKey: null, depth: 0, isActive: true }}
                amounts={amounts(bs.retainedEarnings, figure((f) => f.retainedEarnings))}
              />
              <AccountRow
                line={{ accountId: "current", code: "", name: text("accounting.statements.bs.currentEarnings"), systemKey: null, depth: 0, isActive: true }}
                amounts={amounts(bs.currentEarnings, figure((f) => f.currentEarnings))}
              />
              <SumRow label={text("accounting.statements.bs.totalEquity")} amounts={amounts(bs.totals.equity, figure((f) => f.totals.equity))} />
              <SumRow
                label={text("accounting.statements.bs.totalLiabilitiesAndEquity")}
                amounts={amounts(bs.totals.liabilitiesAndEquity, figure((f) => f.totals.liabilitiesAndEquity))}
                strong
              />
              {bs.difference !== 0 || Object.values(bs.columns ?? {}).some((f) => f.difference !== 0) ? (
                <SumRow label={text("accounting.statements.bs.difference")} amounts={amounts(bs.difference, figure((f) => f.difference))} />
              ) : null}
            </TableBody>
      </TableFrame>
      <p className="text-caption text-ink-3">{text("accounting.statements.bs.yearStart", { day: day(bs.yearStart) })}</p>
      <PartialNote partial={bs.partial} locationId={bs.locationId} />
    </PageShell>
  );
}
