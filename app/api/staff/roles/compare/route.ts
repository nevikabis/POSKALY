import { getLocaleDirection } from "@/config/i18n.config";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { roleCompareDocument } from "@/lib/access/role-compare";
import { loadRoleComparison } from "@/lib/access/role-compare-service";
import { exportReport } from "@/lib/exports/export-response";
import { reportClock } from "@/lib/reports/report-context";
import { auditReportExport } from "@/lib/reports/report-export-audit";
import { formatInstant } from "@/lib/reports/report-format";

/**
 * GET /api/staff/roles/compare?ids=a,b&q=&diff=1&format=json|csv|pdf&locale= —
 * roles review 18: the roles side by side (every role, or `ids` in that
 * order) with their permissions, landing page, dashboard, till limits and
 * sign-in rules. A CSV or PDF is the same table, cut by the screen's search
 * (`q`) and "differences only" (`diff=1`), in the reader's language, and is
 * written to the Activity log.
 */
export const GET = withApi(
  { auth: "user", permission: "staff.manage_roles", rateLimit: { action: "roles:compare", preset: "lenient" } },
  async ({ request, session }) => {
    const { searchParams } = new URL(request.url);
    const ids = (searchParams.get("ids") ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, 100);
    const comparison = await loadRoleComparison(ids);
    const format = searchParams.get("format");
    if (format !== "csv" && format !== "pdf") return successResponse(comparison);

    const locale = fileLocale(searchParams.get("locale") ?? undefined, request.cookies);
    const clock = await reportClock();
    const doc = roleCompareDocument(comparison, {
      t: await serverTranslate(locale),
      locale,
      direction: getLocaleDirection(locale),
      businessName: clock.businessName,
      generatedAt: formatInstant(clock.now.toISOString(), locale, clock.timezone),
      fileDay: clock.today,
      query: searchParams.get("q") ?? undefined,
      differencesOnly: searchParams.get("diff") === "1",
    });
    const file = await exportReport(doc, format, { landscape: true });
    await auditReportExport(request, session, { report: "role-comparison", format, search: searchParams });
    return file;
  },
);
