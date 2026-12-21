import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ReportView } from "@/components/reports/report-view";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { ApiError, RateLimitError } from "@/lib/api/errors";
import { countRequest, SIGNED_IN_ALLOWANCE } from "@/lib/api/rate-limit-middleware";
import { localeHref } from "@/lib/i18n/locale-routing";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { ANY_REPORT_PERMISSION, isReportGroup, isReportKey, readableLinks, readableReports, withoutHotelHidden } from "@/lib/reports/report-catalog";
import { reportWordsFor } from "@/lib/reports/hotel-report-words";
import { searchOf } from "@/lib/reports/report-query";
import { reportViewerOf } from "@/lib/reports/report-context";
import { SCREEN_MAX_ROWS } from "@/lib/reports/report-types";
import { runReport } from "@/lib/reports/run-report";

interface PageProps {
  params: Promise<{ locale: string; group: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * Reports → one group (sales, inventory, …): its reports as tabs, the one
 * in `?report=` (else the group's first) with its period, branch and
 * options from the URL. Rendered on the server from the same runner the
 * report route answers with; never cached (the figures move with every sale).
 */
export default async function ReportGroupPage({ params, searchParams }: PageProps) {
  const [{ locale, group }, search] = await Promise.all([params, searchParams]);
  setRequestLocale(locale);
  // The staff reports moved onto the sales page (2026-10-20): an old link lands there, filters kept.
  if (group === "staff") {
    const kept = searchOf(search).toString();
    redirect(await localeHref(locale, `/reports/sales${kept ? `?${kept}` : ""}`));
  }
  if (!isReportGroup(group)) notFound();
  const session = await requirePermission(locale, ANY_REPORT_PERMISSION);
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const hidden = await hiddenNavFeatures();
  const reports = readableReports(session.user.permissions, group, hidden);
  if (reports.length === 0) redirect(await localeHref(locale, "/forbidden"));

  const query = searchOf(search);
  const asked = query.get("report");
  const entry = reports.find((report) => report.key === asked) ?? reports[0]!;
  if (asked && isReportKey(asked) && entry.key !== asked) redirect(await localeHref(locale, "/forbidden"));
  // A hand-edited id reads as no filter rather than an error page.
  for (const key of ["location", "party"]) if (query.has(key) && !OBJECT_ID.test(query.get(key)!)) query.delete(key);

  // R11: the page runs the same aggregations as the report route, so it counts against a limit too
  // (the lenient preset for a signed-in person: far above anyone clicking through filters).
  const refusal = await countRequest(`user:${session.user.id}:reports:page`, "lenient", SIGNED_IN_ALLOWANCE);
  if (refusal) throw new RateLimitError("Too many reports opened in a short time. Wait a few minutes and try again.", refusal.resetIn);

  const viewer = reportViewerOf(session.user);
  let run: Awaited<ReturnType<typeof runReport>>;
  try {
    run = await runReport(entry.key, query, session.user, SCREEN_MAX_ROWS);
  } catch (error) {
    // A branch outside the viewer's; a statement's party outside their branches, or gone.
    if (error instanceof ApiError && error.statusCode === 403) redirect(await localeHref(locale, "/forbidden"));
    if (error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 400)) notFound();
    throw error;
  }
  const locations = entry.location ? await visibleBranches(viewer.scope) : [];
  const tabs = withoutHotelHidden(reports, hidden);
  return (
    <ReportView
      key={`${entry.key}:${query.toString()}`}
      group={group}
      entry={entry}
      // Posmic D-847: a hotel's tabs leave out another business's reports (the address still opens) and read in its words.
      reports={tabs.includes(entry) ? tabs : [...tabs, entry]}
      words={reportWordsFor(hidden.includes("notHotel"))}
      links={readableLinks(session.user.permissions, group)
        .filter((link) => link.tab)
        .map(({ key, href }) => ({ key, href }))}
      result={run.result}
      locations={locations}
      today={run.clock.today}
      fiscalYearStart={run.clock.fiscalYearStart}
      timezone={run.clock.timezone}
    />
  );
}
