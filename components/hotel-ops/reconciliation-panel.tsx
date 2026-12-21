"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet } from "@/lib/hotel/hotel-api";
import { PMS_REPORT_KEYS, pmsReportHref, type FolioReconciliation } from "./reconciliation-view";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * BT Wave 3 Lane H6 (D-790): under the PMS report (reports-section.tsx), the folio reconciliation for the same period and branch
 * (`GET /api/v1/hotel/reports/folio-reconciliation`): each check expected against actual, the differences listed; and each
 * PMS report opened in the Reports hub, where it is exported as CSV, PDF or Excel through the report path.
 */
export function ReconciliationPanel({ branchId, period }: { branchId: string; period: { fromDay: string; toDay: string } }) {
  const t = useFallbackTranslator(useTranslations());
  const [data, setData] = useState<FolioReconciliation | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await hGet<FolioReconciliation>("/reports/folio-reconciliation", { locationId: branchId || undefined, fromDay: period.fromDay, toDay: period.toDay }));
    } catch (error) {
      setData(null);
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
    }
  }, [branchId, period.fromDay, period.toDay, t]);
  useEffect(() => void load(), [load]);

  return (
    <section className="space-y-3" data-testid="hotel-folio-reconciliation">
      <h2 className="text-small font-semibold">{t("hotelOps.reconciliation.title", "Folio reconciliation")}</h2>
      {data ? (
        <>
          <TableFrame>
            <TableHeader className="text-ink-3">
              <TableRow>
                <TableHead className="font-normal">{t("hotelOps.reconciliation.check", "Check")}</TableHead>
                <TableHead className="text-end font-normal">{t("hotelOps.reconciliation.expected", "Expected")}</TableHead>
                <TableHead className="text-end font-normal">{t("hotelOps.reconciliation.actual", "Actual")}</TableHead>
                <TableHead className="text-end font-normal">{t("hotelOps.reconciliation.difference", "Difference")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.checks.map((check) => (
                <TableRow key={check.key} className="border-t">
                  <TableCell>{t(`hotelOps.reconciliation.checks.${check.key}`, check.key)}</TableCell>
                  <TableCell className="text-end">{check.expected}</TableCell>
                  <TableCell className="text-end">{check.actual}</TableCell>
                  <TableCell className="text-end">{check.difference}</TableCell>
                  <TableCell className="ps-2">
                    <Badge variant={check.matches ? "success" : "warning"}>{check.matches ? t("hotelOps.reconciliation.matches", "Matches") : t("hotelOps.reconciliation.differs", "Differs")}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
          <p className="text-caption text-ink-3">
            {t("hotelOps.reconciliation.ledger", "Guest ledger 2390 now: {journal} in the books, {events} by the hotel's money rows ({unposted} rows still to post); {count} open folios hold {open}; deposits held {held}.", {
              journal: data.ledger.journal,
              events: data.ledger.events,
              unposted: data.ledger.unpostedRows,
              count: data.ledger.openFolioCount,
              open: data.ledger.openFolios,
              held: data.ledger.heldDeposits,
            })}
          </p>
          {data.differences.length ? (
            <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
              {data.differences.map((entry, index) => (
                <li key={`${entry.kind}-${entry.reference}-${index}`} className="flex flex-wrap justify-between gap-2 px-3 py-1.5">
                  <span>
                    {t(`hotelOps.reconciliation.kinds.${entry.kind}`, entry.kind)} · <span className="font-medium">{entry.reference}</span> · {entry.detail}
                  </span>
                  {entry.kind !== "unposted" ? <span className="tabular-nums">{t("hotelOps.reconciliation.differenceLine", "{expected} → {actual} ({difference})", { expected: entry.expected, actual: entry.actual, difference: entry.difference })}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-small text-ink-3">{t("hotelOps.reconciliation.none", "No difference.")}</p>
          )}
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 text-small">
        <span className="text-ink-3">{t("hotelOps.reconciliation.export", "Export (CSV, PDF, Excel) from Reports:")}</span>
        {PMS_REPORT_KEYS.map((key) => (
          <Link key={key} className="underline-offset-2 hover:underline" href={pmsReportHref(key, period, branchId)}>
            {t(`reports.list.${key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}.title`, key)}
          </Link>
        ))}
      </div>
    </section>
  );
}
