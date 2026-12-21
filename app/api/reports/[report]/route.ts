import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { ANY_REPORT_PERMISSION, isReportKey } from "@/lib/reports/report-catalog";
import { reportAnswer } from "@/lib/reports/report-answer";
import { auditReportExport } from "@/lib/reports/report-export-audit";

/**
 * GET /api/reports/{report}?period=|from=&to=&location=&party=&<option>=&format=json|csv|pdf&locale=
 *
 * Every report of the hub (lib/reports/report-catalog.ts) through one route:
 * any `reports.*` key opens the door, then the report's own permission is
 * checked (403), the viewer's branches scope the figures, and the answer is
 * the JSON the screen renders or its CSV / PDF.
 */
export const GET = withApi<{ report: string }>(
  { auth: "user", permission: ANY_REPORT_PERMISSION, rateLimit: { action: "reports:read", preset: "moderate" } },
  async ({ request, session, params }) => {
    const { report } = params;
    if (!isReportKey(report)) throw new NotFoundError("No such report");
    const search = new URL(request.url).searchParams;
    const answer = await reportAnswer(report, search, session.user, request.cookies);
    // G15: a file leaving is recorded, as the list exports record theirs.
    const format = search.get("format");
    if ((format === "csv" || format === "pdf") && answer.ok) await auditReportExport(request, session, { report, format, search });
    return answer;
  },
);
