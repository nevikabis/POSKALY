"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RECORD_ROW, RecordCell, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import Link from "@/components/language/link";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { cn } from "@/lib/utils";
import { describeApiError } from "@/lib/api/client";
import { cGet, num, type ReportsSummary } from "../logistics/logistics-api";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/** The five catering reports of the report catalog (core reports/report-catalog.ts), in the order the page lists them. */
const CATERING_REPORTS = [
  { key: "catering-upcoming-events", words: "upcoming" },
  { key: "catering-instalments-due", words: "instalments" },
  { key: "catering-revenue", words: "revenue" },
  { key: "catering-event-margin", words: "margin" },
  { key: "catering-equipment-out", words: "equipment" },
] as const;

/**
 * BT Catering C4 (D-808): Catering → Reports: a strip of what needs a look now (the next 7 days' sessions, instalments overdue,
 * equipment overdue, this month's revenue) and the five catering reports, each opened in Reports (the report path: the table,
 * the chart, CSV and PDF) for the branch picked. The prints (event sheet, contract) open from an event's Logistics tab.
 */
export function CateringReportsPage({ branches, workingBranchId }: { branches: Array<{ id: string; name: string }>; workingBranchId: string | null }) {
  const t = useTranslations("catering.c4.reports");
  const formatMoney = useCurrencyFormatter();
  const fmtMoney = (value: string | number | null | undefined) => formatMoney(num(value));
  const [branchId, setBranchId] = useState(workingBranchId ?? "");
  const [summary, setSummary] = useState<ReportsSummary | null>(null);

  useEffect(() => {
    let live = true;
    setSummary(null);
    cGet<ReportsSummary>("/reports/summary", { locationId: branchId || undefined })
      .then((answer) => live && setSummary(answer))
      .catch((error: unknown) => live && toast.error(describeApiError(error, t("loadFailed"))));
    return () => {
      live = false;
    };
  }, [branchId, t]);

  const columns: RecordColumn[] = [
    { key: "report", head: t("columns.report"), width: "minmax(0,16rem)" },
    { key: "what", head: t("columns.what"), width: "minmax(0,1fr)" },
  ];
  const href = (key: string) => `/reports/operations?report=${key}${branchId ? `&location=${branchId}` : ""}`;
  const tiles: Array<[string, string, string]> = summary
    ? [
        [t("tiles.sessionsNext7"), String(summary.sessionsNext7), t("tiles.guests", { count: summary.guestsNext7 })],
        [t("tiles.owedOverdue"), fmtMoney(summary.owedOverdue), t("tiles.instalments", { count: summary.instalmentsOverdue })],
        [t("tiles.equipmentOverdue"), String(summary.equipmentOverdue), t("tiles.allocations")],
        [t("tiles.revenueThisMonth"), fmtMoney(summary.revenueThisMonth), t("tiles.eventsClosed", { count: summary.eventsClosedThisMonth })],
      ]
    : [];

  return (
    <div className="space-y-6" data-testid="catering-reports">
      {branches.length > 1 ? (
        <NativeSelect className="w-56" value={branchId} onChange={(event) => setBranchId(event.target.value)} aria-label={t("branch")}>
          <option value="">{t("allBranches")}</option>
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      {!summary ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <StatStrip>
          {tiles.map(([label, value, line]) => (
            <StatStripCell key={label} label={label} value={value} hint={line} />
          ))}
        </StatStrip>
      )}
      <RecordList columns={columns}>
        <RecordRows>
          {CATERING_REPORTS.map((report) => (
            <li key={report.key}>
              <Link className={cn(RECORD_ROW, "hover:bg-subtle")} href={href(report.key)}>
                <RecordLead>
                  <span className="block truncate text-body font-semibold text-ink">{t(`list.${report.words}.title`)}</span>
                  <RecordFold className="text-caption">{t(`list.${report.words}.description`)}</RecordFold>
                </RecordLead>
                <RecordCell className="text-ink-2">{t(`list.${report.words}.description`)}</RecordCell>
              </Link>
            </li>
          ))}
        </RecordRows>
      </RecordList>
      <p className="text-small text-ink-3">{t("printsHint")}</p>
    </div>
  );
}
