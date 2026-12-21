"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useBranches } from "@/components/jobs/job-pickers";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, type OperationsReport } from "@/lib/laundry/laundry-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * BT L2 Laundry (D-783, 11-laundry.md "Operations reports"): a branch's (or every branch's) operations over a period: garments
 * in and out, turnaround per service, time per department, rewash and QC fail rates, the batches' chemical cost per garment
 * and per kg, complaints and the compensation paid, deliveries done and failed tries by reason. The manager's.
 */

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export function ReportsSection() {
  const t = useTranslations("laundry.reports");
  const tDept = useTranslations("laundry.departments");
  const branches = useBranches();
  const formatMoney = useCurrencyFormatter();
  const money = (amount: string | null) => (amount === null ? "—" : formatMoney(Number(amount)));
  const [fromDay, setFromDay] = useState(() => isoDay(new Date(Date.now() - 29 * 86_400_000)));
  const [toDay, setToDay] = useState(() => isoDay(new Date()));
  const [locationId, setLocationId] = useState("");
  const [report, setReport] = useState<OperationsReport | null>(null);

  const load = useCallback(async () => {
    try {
      setReport(await lGet<OperationsReport>("/reports/operations", { fromDay, toDay, locationId: locationId || undefined }));
    } catch (error) {
      setReport(null);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [fromDay, toDay, locationId, t]);
  useEffect(() => void load(), [load]);

  return (
    <section className="space-y-6" data-testid="laundry-reports">
      <FiltersBar>
        <FilterField id="laundry-from" label={t("from")}><DateField id="laundry-from" value={fromDay} onChange={setFromDay} /></FilterField>
        <FilterField id="laundry-to" label={t("to")}><DateField id="laundry-to" value={toDay} onChange={setToDay} /></FilterField>
        <NativeSelect aria-label={t("branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
          <option value="">{t("allBranches")}</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </NativeSelect>
        <Button variant="secondary" onClick={() => void load()}>{t("refresh")}</Button>
      </FiltersBar>

      {report ? (
        <>
          <StatStrip>
            <StatStripCell label={t("received")} value={String(report.garments.received)} hint={`${t("handedOver")} ${report.garments.handedOver}`} />
            <StatStripCell label={t("inProcess")} value={String(report.garments.inProcessNow)} />
            <StatStripCell label={t("rewashRate")} value={`${Number(report.garments.rewashRate)}%`} />
            <StatStripCell label={t("qcFailRate")} value={`${Number(report.qc.failRate)}%`} />
          </StatStrip>

          <section className="grid gap-6 lg:grid-cols-2">
            <FigureTable
              title={t("turnaround")}
              empty={t("none")}
              rows={report.turnaround.map((row) => [row.service, t("garments", { count: row.garments }), row.averageHours === null ? "—" : t("hours", { hours: row.averageHours })])}
            />
            <FigureTable
              title={t("departments")}
              empty={t("none")}
              rows={report.departments.map((row) => [tDept(row.department), t("passes", { count: row.passes }), row.averageMinutes === null ? "—" : t("minutes", { minutes: row.averageMinutes })])}
            />
          </section>

          <section className="grid gap-6 lg:grid-cols-3">
            <FigureTable
              title={t("batches")}
              empty={t("none")}
              rows={[
                [t("batchCount", { count: report.batches.batches, failed: report.batches.failed })],
                [t("chemicalCost", { cost: money(report.batches.cost) })],
                ...(report.batches.costPerGarment === null ? [] : [[t("perGarment", { cost: money(report.batches.costPerGarment) })]]),
                ...(report.batches.costPerKg === null ? [] : [[t("perKg", { cost: money(report.batches.costPerKg), kg: Number(report.batches.kg) })]]),
              ]}
            />
            <FigureTable
              title={t("complaints")}
              empty={t("none")}
              rows={[
                [t("opened", { count: report.complaints.opened })],
                [Object.entries(report.complaints.byKind).filter(([, count]) => count > 0).map(([kind, count]) => `${t(`kinds.${kind}`)} ${count}`).join(" · ") || t("none")],
                [t("compensation", { amount: money(report.complaints.compensationPaid), payout: money(report.complaints.payout), credit: money(report.complaints.storeCredit) })],
              ]}
            />
            <FigureTable
              title={t("deliveries")}
              empty={t("none")}
              rows={[
                [t("deliveriesDone", { deliveries: report.deliveries.deliveriesDone, pickups: report.deliveries.pickupsDone })],
                [t("failedTries", { count: report.deliveries.failedAttempts })],
                ...(report.deliveries.failedAttempts > 0 ? [[Object.entries(report.deliveries.failedByReason).filter(([, count]) => count > 0).map(([reason, count]) => `${t(`reasons.${reason}`)} ${count}`).join(" · ")]] : []),
                [t("charges", { amount: money(report.deliveries.charges) })],
              ]}
            />
          </section>
        </>
      ) : null}
    </section>
  );
}

/** A framed table under its title: one line per row (its cells in order, the first in ink, the rest at the end), or one line saying there is nothing. */
function FigureTable({ title, rows, empty }: { title: string; rows: string[][]; empty: string }) {
  return (
    <div className="space-y-2">
      <h3 className="text-body font-semibold text-ink">{title}</h3>
      <TableFrame>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow><TableCell className="py-6 text-center text-ink-3">{empty}</TableCell></TableRow>
          ) : (
            rows.map((row, index) => (
              <TableRow key={index}>
                {row.map((value, at) => <TableCell key={at} className={at === 0 ? "text-ink" : "text-end text-ink-2 tabular-nums"}>{value}</TableCell>)}
              </TableRow>
            ))
          )}
        </TableBody>
      </TableFrame>
    </div>
  );
}
