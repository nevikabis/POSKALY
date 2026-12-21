import { getLocaleDirection } from "@/config/i18n.config";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { exportReport } from "@/lib/exports/export-response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { timesheetDocument } from "@/lib/hr/timesheet-export";
import { TimesheetExportQuery } from "@/lib/hr/timesheet-schemas";
import { timesheetFileData } from "@/lib/hr/timesheets";
import { reportClock } from "@/lib/reports/report-context";
import { auditReportExport } from "@/lib/reports/report-export-audit";
import { formatInstant } from "@/lib/reports/report-format";

/**
 * GET /api/hr/timesheets/export?from=&to=&locationId=&employeeId=&format=csv|pdf&locale=
 * — the timesheet as a file (docs/HRM_PLAN.md §4.10, D2, `hr.view`): one row
 * per time entry, for the accountant or a payroll app. Recorded in the
 * Activity log.
 */
export const GET = withApi(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:timesheets:export", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const query = validateQuery(request, TimesheetExportQuery);
    const data = await timesheetFileData(hrActorOf(request, session), query);
    const locale = fileLocale(query.locale, request.cookies);
    const clock = await reportClock();
    const doc = timesheetDocument(data.people, {
      t: await serverTranslate(locale),
      locale,
      direction: getLocaleDirection(locale),
      businessName: clock.businessName,
      from: data.from,
      to: data.to,
      branchName: data.branchName,
      generatedAt: formatInstant(clock.now.toISOString(), locale, clock.timezone),
      overtimeOn: data.overtimeOn,
    });
    const file = await exportReport(doc, query.format, { landscape: true });
    await auditReportExport(request, session, { report: "hr-timesheet", format: query.format, search: new URL(request.url).searchParams });
    return file;
  },
);
