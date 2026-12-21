"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useDayLabel } from "@/components/common/use-day-label";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, todayDay } from "@/lib/hotel/hotel-api";
import { monthSoFar, num, type Figures, type PmsReport } from "./ops-view";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { ReconciliationPanel } from "./reconciliation-panel";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * BT Wave 2 Lane H3 (D-785): the PMS report for a period (the month so far to start) and a branch or every branch: occupancy,
 * ADR and RevPAR (a room out of order is out of the available count), night by night with arrivals and departures, no-shows and
 * cancellations with their bookings, housekeeping times by housekeeper, and the rooms out of order with their reasons.
 */
export function ReportsSection({ branchId }: { branchId: string }) {
  const t = useFallbackTranslator(useTranslations());
  const format = useCurrencyFormatter();
  const dayLabel = useDayLabel();
  const [period, setPeriod] = useState(() => monthSoFar(todayDay()));
  const [report, setReport] = useState<PmsReport | null>(null);

  const load = useCallback(async () => {
    try {
      setReport(await hGet<PmsReport>("/reports/pms", { locationId: branchId || undefined, fromDay: period.fromDay, toDay: period.toDay }));
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
    }
  }, [branchId, period, t]);
  useEffect(() => void load(), [load]);

  const money = (value: string) => format(num(value));
  const moneyFigures = (figures: Figures) => [
    [t("hotelOps.reports.occupancy", "Occupancy"), `${num(figures.occupancyPercent).toFixed(1)}%`],
    [t("hotelOps.reports.adr", "ADR"), money(figures.adr)],
    [t("hotelOps.reports.revpar", "RevPAR"), money(figures.revpar)],
    [t("hotelOps.reports.revenue", "Room revenue"), money(figures.revenue)],
  ];
  const nightFigures = (figures: Figures) => [
    [t("hotelOps.reports.sold", "Room-nights sold"), String(figures.soldNights)],
    [t("hotelOps.reports.available", "Available room-nights"), String(figures.availableNights)],
    [t("hotelOps.reports.outOfOrderNights", "Out of order (room-nights)"), String(figures.outOfOrderNights)],
  ];

  return (
    <section className="space-y-6" data-testid="hotel-reports">
      <FiltersBar>
        <FilterField id="hotel-report-from" label={t("hotelOps.reports.from", "From")}>
          <DateField id="hotel-report-from" value={period.fromDay} onChange={(value) => value && setPeriod({ ...period, fromDay: value })} />
        </FilterField>
        <FilterField id="hotel-report-to" label={t("hotelOps.reports.to", "Up to (not included)")}>
          <DateField id="hotel-report-to" value={period.toDay} onChange={(value) => value && setPeriod({ ...period, toDay: value })} />
        </FilterField>
        <Button variant="secondary" onClick={() => setPeriod(monthSoFar(todayDay()))}>{t("hotelOps.reports.thisMonth", "This month")}</Button>
      </FiltersBar>
      {!report ? (
        <Skeleton className="h-60 w-full" />
      ) : (
        <>
          <div className="space-y-3">
            <StatStrip>
              {moneyFigures(report.whole).map(([label, value], index) => <StatStripCell key={label} label={label} value={value} strong={index === 3} />)}
            </StatStrip>
            <StatStrip>
              {nightFigures(report.whole).map(([label, value]) => <StatStripCell key={label} label={label} value={value} />)}
            </StatStrip>
          </div>

          {report.branches.length > 1 ? (
            <TableFrame>
              <TableHeader>
                <TableRow className="text-ink-3">
                  <TableHead>{t("hotelOps.reports.branch", "Branch")}</TableHead>
                  <TableHead>{t("hotelOps.reports.rooms", "Rooms")}</TableHead>
                  <TableHead>{t("hotelOps.reports.occupancy", "Occupancy")}</TableHead>
                  <TableHead>{t("hotelOps.reports.adr", "ADR")}</TableHead>
                  <TableHead>{t("hotelOps.reports.revpar", "RevPAR")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.branches.map((row) => (
                  <TableRow key={row.locationId} className="border-t border-border">
                    <TableCell>{row.locationName}</TableCell>
                    <TableCell className="tabular-nums">{row.rooms}</TableCell>
                    <TableCell className="tabular-nums">{num(row.occupancyPercent).toFixed(1)}%</TableCell>
                    <TableCell className="tabular-nums">{money(row.adr)}</TableCell>
                    <TableCell className="tabular-nums">{money(row.revpar)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1 text-small">
              <h2 className="text-body font-semibold text-ink">{t("hotelOps.reports.movement", "Arrivals and departures")}</h2>
              <p>{t("hotelOps.reports.movementLine", "{arrivals} arrivals, {departures} departures, {noShows} no-shows, {cancellations} cancellations", { arrivals: report.movement.arrivals, departures: report.movement.departures, noShows: report.movement.noShows, cancellations: report.movement.cancellations })}</p>
              {[...report.movement.noShowList, ...report.movement.cancellationList].slice(0, 30).map((line) => (
                <p key={line.id} className="text-ink-3">{`${line.number} · ${line.bookerName} · ${dayLabel(line.arrival)} · ${line.status}`}</p>
              ))}
            </div>
            <div className="space-y-1 text-small">
              <h2 className="text-body font-semibold text-ink">{t("hotelOps.reports.housekeeping", "Housekeeping")}</h2>
              <p>
                {t("hotelOps.reports.housekeepingLine", "{done} rooms cleaned ({inspected} inspected, {reopened} reopened); {minutes} min a room, {wait} min to inspection", {
                  done: report.housekeeping.tasksDone,
                  inspected: report.housekeeping.inspected,
                  reopened: report.housekeeping.reopened,
                  minutes: report.housekeeping.averageCleaningMinutes ?? "–",
                  wait: report.housekeeping.averageInspectionWaitMinutes ?? "–",
                })}
              </p>
              {report.housekeeping.byStaff.map((row) => (
                <p key={row.staffId} className="text-ink-3">{`${row.name}: ${row.tasksDone} · ${row.averageCleaningMinutes ?? "–"} min`}</p>
              ))}
            </div>
          </div>

          <div className="space-y-1 text-small">
            <h2 className="text-body font-semibold text-ink">{t("hotelOps.reports.outOfOrder", "Rooms out of order")}</h2>
            {report.outOfOrder.length === 0 ? <p className="text-ink-3">{t("hotelOps.reports.noOutOfOrder", "None in this period.")}</p> : null}
            {report.outOfOrder.map((row) => (
              <p key={row.roomId}>{t("hotelOps.reports.outOfOrderLine", "Room {number}: {nights} nights", { number: row.number, nights: row.nights })} <span className="text-ink-3">{row.reasons.join("; ")}</span></p>
            ))}
          </div>

          <TableFrame data-testid="hotel-report-nights">
            <TableHeader>
              <TableRow className="text-ink-3">
                <TableHead>{t("hotelOps.reports.night", "Night")}</TableHead>
                <TableHead>{t("hotelOps.reports.sold", "Room-nights sold")}</TableHead>
                <TableHead>{t("hotelOps.reports.occupancy", "Occupancy")}</TableHead>
                <TableHead>{t("hotelOps.reports.adr", "ADR")}</TableHead>
                <TableHead>{t("hotelOps.reports.arrivals", "Arrivals")}</TableHead>
                <TableHead>{t("hotelOps.reports.departures", "Departures")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.byNight.map((row) => (
                <TableRow key={row.night} className="border-t border-border">
                  <TableCell>{dayLabel(row.night)}</TableCell>
                  <TableCell className="tabular-nums">{row.soldNights}</TableCell>
                  <TableCell className="tabular-nums">{num(row.occupancyPercent).toFixed(1)}%</TableCell>
                  <TableCell className="tabular-nums">{money(row.adr)}</TableCell>
                  <TableCell className="tabular-nums">{row.arrivals}</TableCell>
                  <TableCell className="tabular-nums">{row.departures}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        </>
      )}
      {/* BT H6 (D-790): the folio reconciliation and each report's export through the Reports hub. */}
      <ReconciliationPanel branchId={branchId} period={period} />
    </section>
  );
}
