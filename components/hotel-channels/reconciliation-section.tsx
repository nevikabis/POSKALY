"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { RECORD_ROW, RecordCell, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Scale } from "@/components/icons/i/scale";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { addDays, hGet, num, todayDay } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { ReconcileProblem, ReconcileReport } from "./channel-view";

/**
 * BT Wave 3 Lane H4 (D-788): the channels' bookings against ours by arrival: the dates, amounts and statuses that differ, a
 * prepaid booking's folio amount or the OTA's payout missing or different, the payouts that matched no booking; only the rows
 * with a problem by default.
 */
export function ReconciliationSection() {
  const t = useFallbackTranslator(useTranslations());
  const money = useCurrencyFormatter();
  const [fromDay, setFromDay] = useState(addDays(todayDay(), -30));
  const [toDay, setToDay] = useState(todayDay());
  const [onlyProblems, setOnlyProblems] = useState(true);
  const [report, setReport] = useState<ReconcileReport | null>(null);

  const load = useCallback(async () => {
    try {
      setReport(await hGet<ReconcileReport>("/channel-reconciliation", { fromDay, toDay, onlyProblems: onlyProblems ? "true" : "false" }));
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  }, [fromDay, toDay, onlyProblems, t]);
  useEffect(() => void load(), [load]);

  const problemLabel = (problem: ReconcileProblem) =>
    ({
      dates: t("hotelChannels.reconciliation.dates", "Dates differ"),
      amount: t("hotelChannels.reconciliation.amount", "Amount differs"),
      status: t("hotelChannels.reconciliation.status", "Status differs"),
      payout_missing: t("hotelChannels.reconciliation.payoutMissing", "No payout yet"),
      payout_amount: t("hotelChannels.reconciliation.payoutAmount", "Payout differs"),
      prepaid_missing: t("hotelChannels.reconciliation.prepaidMissing", "Prepaid not on the folio"),
    })[problem];

  const columns: RecordColumn[] = [
    { key: "channel", head: t("hotelChannels.reconciliation.channel", "Channel"), width: "minmax(0,1fr)" },
    { key: "theirs", head: t("hotelChannels.reconciliation.theirs", "At the channel"), width: "minmax(0,1.2fr)" },
    { key: "ours", head: t("hotelChannels.reconciliation.ours", "Ours"), width: "minmax(0,1.2fr)" },
    { key: "money", head: t("hotelChannels.reconciliation.money", "Prepaid / payout"), width: "minmax(0,10rem)", end: true },
    { key: "problems", head: t("hotelChannels.reconciliation.problems", "Problems"), width: "minmax(0,12rem)" },
  ];

  return (
    <div className="space-y-4">
      <FiltersBar end={report ? t("hotelChannels.reconciliation.summary", "{matched} match, {mismatched} do not", { matched: report.matched, mismatched: report.mismatched }) : null}>
        <FilterField id="reconciliation-from" label={t("hotelChannels.reconciliation.from", "Arriving from")}>
          <DateField id="reconciliation-from" value={fromDay} onChange={(value) => value && setFromDay(value)} />
        </FilterField>
        <FilterField id="reconciliation-to" label={t("hotelChannels.reconciliation.to", "to")}>
          <DateField id="reconciliation-to" value={toDay} onChange={(value) => value && setToDay(value)} />
        </FilterField>
        <label className="flex items-center gap-2 text-small text-ink-2">
          <Checkbox checked={onlyProblems} onCheckedChange={setOnlyProblems} />
          {t("hotelChannels.reconciliation.onlyProblems", "Only what does not match")}
        </label>
      </FiltersBar>
      {report && report.rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Scale />} title={t("hotelChannels.reconciliation.emptyTitle", "Nothing to reconcile")} description={t("hotelChannels.reconciliation.emptyText", "No channel booking arrives in these dates, or none of them differs from ours.")} />
      ) : null}
      {report && report.rows.length > 0 ? (
        <RecordList columns={columns}>
          <RecordRows>
            {report.rows.map((row) => {
              const theirs = `${row.channel.arrival} → ${row.channel.departure} · ${money(num(row.channel.total))} · ${row.channel.status}`;
              const ours = row.ours ? `${row.reservationNumber ?? ""} · ${row.ours.arrival} → ${row.ours.departure} · ${money(num(row.ours.roomTotal))} · ${row.ours.status}` : "—";
              const paid = row.channel.prepaid ? `${money(num(row.otaPrepaid))} / ${money(num(row.payoutsGross))}` : "—";
              return (
                <li key={row.channelBookingId}>
                  <div className={cn(RECORD_ROW, "hover:bg-card")}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.channelName} · {row.externalId}</span>
                      <RecordFold className="text-caption">{theirs}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{theirs}</RecordCell>
                    <RecordCell className="text-ink-2">{ours}</RecordCell>
                    <RecordCell end className="tabular-nums text-ink-2">{paid}</RecordCell>
                    <RecordCell className="flex-wrap gap-1">{row.problems.map((problem) => <Badge key={problem} variant="destructive">{problemLabel(problem)}</Badge>)}</RecordCell>
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      ) : null}
      {report && report.unmatchedPayouts.length ? (
        <section className="space-y-2">
          <h3 className="text-body font-semibold text-ink">{t("hotelChannels.reconciliation.unmatched", "Payouts that matched no booking")}</h3>
          <ul className="divide-y divide-border rounded-card border border-border bg-card text-small shadow-card">
            {report.unmatchedPayouts.map((payout) => (
              <li key={payout.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="text-ink-2">{payout.receivedOn} · {payout.externalId ?? "—"}{payout.reference ? ` · ${payout.reference}` : ""}</span>
                <span className="font-semibold tabular-nums">{money(num(payout.grossAmount))}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
