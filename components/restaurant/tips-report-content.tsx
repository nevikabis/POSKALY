"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeRefusal } from "@/lib/api/client";
import { rstT3Api, type TipsReport } from "@/lib/restaurant/rst-t3-client";
import type { BranchChoice } from "@/lib/restaurant/restaurant-view";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { NoBranch, ReadRefused, RestaurantPageHeader } from "./restaurant-page-header";
import { PayTipsDialog, TipPayoutsDialog } from "./tip-payouts-dialog";

/** The window's day, as the report reads it: a local day's start (`from`) or the next day's start (`to`). */
function dayStart(day: string, next = false): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date! + (next ? 1 : 0)).toISOString();
}

/**
 * rst-t3 (Posmic RST15, D-351): Restaurant → Tips report (`/restaurant/tips`, `restaurant.manage` or `reports.sales`): each
 * staff member's tips taken and paid out at the branch in the days chosen (every day by default), and what they are owed
 * now. A manager pays tips out (from the branch's cash; at the till from its drawer) and voids a payout made by mistake.
 */
export function TipsReportContent({ branches, branch, canPayOut }: { branches: readonly BranchChoice[]; branch: BranchChoice | null; canPayOut: boolean }) {
  const t = useTranslations("restaurant.tips");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [report, setReport] = useState<TipsReport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [payoutsOf, setPayoutsOf] = useState<{ id: string; name: string } | null>(null);
  const [paying, setPaying] = useState(false);
  const money = useCurrencyFormatter(report?.currency);

  const load = useCallback(async () => {
    if (!branch) return;
    setProblem(null);
    try {
      setReport(await rstT3Api.tipsReport({ locationId: branch.id, ...(from ? { from: dayStart(from) } : {}), ...(to ? { to: dayStart(to, true) } : {}) }));
    } catch (error) {
      setProblem(describeRefusal(error, t("loadFailed")));
    }
  }, [branch, from, to, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const header = (
    <RestaurantPageHeader
      title={t("title")}
      description={t("description")}
      branches={branches}
      branch={branch}
      primary={
        canPayOut && branch ? (
          <Button type="button" onClick={() => setPaying(true)} data-tips-pay-open="">
            <HandCoins className="size-4" />
            {t("payTips")}
          </Button>
        ) : undefined
      }
    />
  );
  if (!branch) {
    return (
      <PageShell width="form">
        {header}
        <NoBranch choose={branches.length > 0} />
      </PageShell>
    );
  }

  return (
    <PageShell data-tips-report={branch.id}>
      {header}
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="tips-from">{t("from")}</Label>
          <DateField id="tips-from" className="w-48" value={from} placeholder={t("allTime")} onChange={setFrom} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="tips-to">{t("to")}</Label>
          <DateField id="tips-to" className="w-48" value={to} placeholder={t("allTime")} onChange={setTo} />
        </div>
        {from || to ? (
          <Button type="button" variant="quiet" onClick={() => { setFrom(""); setTo(""); }}>
            {t("allTime")}
          </Button>
        ) : (
          <p className="pb-2 text-small text-ink-2">{t("allTimeHint")}</p>
        )}
      </div>
      {problem ? <ReadRefused message={problem} /> : null}
      {report && report.rows.length === 0 ? <EmptyState kind="empty" icon={<HandCoins />} title={t("empty")} /> : null}
      {report && report.rows.length > 0 ? (
        <>
          <StatStrip>
            <StatStripCell label={t("columns.earned")} value={money(report.totals.earned)} />
            <StatStripCell label={t("columns.paid")} value={money(report.totals.paid)} />
            <StatStripCell label={t("columns.owed")} value={money(report.totals.owed)} strong />
          </StatStrip>
          <Card className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.staff")}</TableHead>
                  <TableHead className="text-end">{t("columns.earned")}</TableHead>
                  <TableHead className="text-end">{t("columns.paid")}</TableHead>
                  <TableHead className="text-end">{t("columns.owed")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.rows.map((row) => (
                  <TableRow key={row.staffId} data-tips-row={row.staffId}>
                    <TableCell className="font-medium text-ink">{row.staffName || t("someone")}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(row.earned)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(row.paid)}</TableCell>
                    <TableCell className="text-end font-semibold tabular-nums">{money(row.owed)}</TableCell>
                    <TableCell className="text-end">
                      <Button type="button" size="sm" variant="quiet" onClick={() => setPayoutsOf({ id: row.staffId, name: row.staffName || t("someone") })}>
                        <ReceiptText className="size-4" />
                        {t("payouts.open")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      ) : null}
      <p className="text-caption text-ink-3">{t("owedHint")}</p>
      <TipPayoutsDialog person={payoutsOf} canVoid={canPayOut} formatPrice={money} onClose={() => setPayoutsOf(null)} onChanged={() => void load()} />
      <PayTipsDialog open={paying} locationId={branch.id} formatPrice={money} onClose={() => setPaying(false)} onPaid={() => void load()} />
    </PageShell>
  );
}
