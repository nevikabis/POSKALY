import { notFound, redirect } from "next/navigation";
import { ReportView } from "@/components/reports/report-view";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import type { AuthSession } from "@/lib/auth/auth";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { ApiError } from "@/lib/api/errors";
import { localeHref } from "@/lib/i18n/locale-routing";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { readableReports, reportEntry, type ReportKey } from "@/lib/reports/report-catalog";
import { reportViewerOf } from "@/lib/reports/report-context";
import { searchOf } from "@/lib/reports/report-query";
import { SCREEN_MAX_ROWS } from "@/lib/reports/report-types";
import { runReport } from "@/lib/reports/run-report";

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * Posmic D-844: one page of Money → Hotel money: a report of the catalogue (the guest ledger is `hotel-open-folios`, …) at
 * its own address under /accounting/hotel, so the menu keeps Money › Hotel money lit. The report alone, without its group's
 * tabs; its period, branch and options from the URL, run as Reports' own group page runs it. Someone the report is not
 * offered to (a part switched off, another business type) is sent to the forbidden page; its key the page has proved
 * (`reportEntry(report).permission`).
 */
export async function HotelMoneyReport({ locale, session, report, searchParams }: { locale: string; session: AuthSession; report: ReportKey; searchParams: Record<string, string | string[] | undefined> }) {
  const wanted = reportEntry(report);
  await openAtWorkingBranch(searchParams, session.user);
  const entry = readableReports(session.user.permissions, wanted.group, await hiddenNavFeatures()).find((candidate) => candidate.key === report);
  if (!entry) redirect(await localeHref(locale, "/forbidden"));

  const query = searchOf(searchParams);
  query.delete("report");
  // A hand-edited id reads as no filter rather than an error page.
  for (const key of ["location", "party"]) if (query.has(key) && !OBJECT_ID.test(query.get(key)!)) query.delete(key);
  let run: Awaited<ReturnType<typeof runReport>>;
  try {
    run = await runReport(entry.key, query, session.user, SCREEN_MAX_ROWS);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 403) redirect(await localeHref(locale, "/forbidden"));
    if (error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 400)) notFound();
    throw error;
  }
  const locations = entry.location ? await visibleBranches(reportViewerOf(session.user).scope) : [];
  return (
    <ReportView
      key={`${entry.key}:${query.toString()}`}
      group={entry.group}
      entry={entry}
      reports={[entry]}
      links={[]}
      result={run.result}
      locations={locations}
      today={run.clock.today}
      fiscalYearStart={run.clock.fiscalYearStart}
      timezone={run.clock.timezone}
    />
  );
}
