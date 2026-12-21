import { getLocaleDirection } from "@/config/i18n.config";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { exportReport } from "@/lib/exports/export-response";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { rosterWeek } from "@/lib/hr/roster";
import { rosterDocument } from "@/lib/hr/roster-print";
import { RosterExportQuery } from "@/lib/hr/roster-schemas";
import { reportClock } from "@/lib/reports/report-context";
import { auditReportExport } from "@/lib/reports/report-export-audit";
import { formatInstant } from "@/lib/reports/report-format";

/**
 * GET /api/hr/roster/export?locationId=&week=&format=csv|pdf&locale= — the
 * week's roster as a file (§4.5, `hr.view`): published shifts only, the PDF
 * landscape, in the reader's language. Recorded in the Activity log.
 */
export const GET = withApi(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:roster:export", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const query = validateQuery(request, RosterExportQuery);
    const week = await rosterWeek(session.user, { locationId: query.locationId, day: query.week });
    const locale = fileLocale(query.locale, request.cookies);
    const clock = await reportClock();
    const doc = rosterDocument(week, {
      t: await serverTranslate(locale),
      locale,
      direction: getLocaleDirection(locale),
      businessName: clock.businessName,
      branchName: week.branches.find((branch) => branch._id === week.locationId)?.name ?? "",
      generatedAt: formatInstant(clock.now.toISOString(), locale, week.timeZone),
      drafts: week.drafts,
    });
    const file = await exportReport(doc, query.format, { landscape: true });
    await auditReportExport(request, session, { report: "hr-roster", format: query.format, search: new URL(request.url).searchParams });
    return file;
  },
);
