import { getLocaleDirection } from "@/config/i18n.config";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { exportReport } from "@/lib/exports/export-response";
import { posReportToDocument } from "@/lib/pos/pos-report-document";
import { buildPOSReport, parseReportPeriod, salesHistoryAccess, SALES_HISTORY_PERMISSIONS } from "@/lib/pos/pos-reports";
import { reportClock } from "@/lib/reports/report-context";
import { auditReportExport } from "@/lib/reports/report-export-audit";
import { formatInstant } from "@/lib/reports/report-format";
import { reportTranslator } from "@/lib/reports/report-text";

/**
 * GET /api/pos/reports?period=today|yesterday|last_7_days|last_30_days|this_month
 *   | from=YYYY-MM-DD&to=YYYY-MM-DD, &locationId=, &registerId=, &cashierId=, &format=json|csv|pdf&locale= —
 * till sales by cashier, by register and by branch, money by tender, and the
 * drawers opened in the period (`reports.sales`, or `reports.sales_own` for the
 * viewer's own figures alone; lib/pos/pos-reports.ts
 * scopes it to the viewer's branches). Days are the business timezone's, as
 * in the reports hub. A CSV or PDF (G13) is the same report through the
 * shared writer (lib/exports), in the reader's language, and is audited.
 */
export const GET = withApi(
  { auth: "user", permission: SALES_HISTORY_PERMISSIONS, rateLimit: { action: "pos:reports", preset: "lenient" } },
  async ({ request, session }) => {
    const { searchParams } = new URL(request.url);
    const clock = await reportClock();
    const report = await buildPOSReport({
      scope: scopeOf(session.user),
      period: parseReportPeriod({ period: searchParams.get("period"), from: searchParams.get("from"), to: searchParams.get("to") }, clock),
      locationId: searchParams.get("locationId") || undefined,
      registerId: searchParams.get("registerId") || undefined,
      cashierId: searchParams.get("cashierId") || undefined,
      ...salesHistoryAccess(session.user),
      clock,
    });
    const format = searchParams.get("format");
    if (format !== "csv" && format !== "pdf") return successResponse(report);

    const locale = fileLocale(searchParams.get("locale") ?? undefined, request.cookies);
    const doc = posReportToDocument(report, {
      t: reportTranslator(await serverTranslate(locale)),
      locale,
      direction: getLocaleDirection(locale),
      businessName: clock.businessName,
      generatedAt: formatInstant(clock.now.toISOString(), locale, clock.timezone),
    });
    const file = await exportReport(doc, format, { landscape: true });
    await auditReportExport(request, session, { report: "sales-history", format, search: searchParams });
    return file;
  },
);
