import "server-only";

import { getLocaleDirection } from "@/config/i18n.config";
import { successResponse } from "@/lib/api/response";
import { exportReport } from "@/lib/exports/export-response";
import { EXPORT_MAX_ROWS } from "@/lib/exports/report-document";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { reportEntry, type ReportKey } from "@/lib/reports/report-catalog";
import { reportToDocument } from "@/lib/reports/report-document";
import { formatInstant } from "@/lib/reports/report-format";
import { reportTranslator } from "@/lib/reports/report-text";
import { SCREEN_MAX_ROWS } from "@/lib/reports/report-types";
import { runReport } from "@/lib/reports/run-report";

type Cookies = { get(name: string): { value: string } | undefined };

/**
 * The report route's answer: the result as JSON (a screen's page of rows),
 * or the CSV / PDF of the same report with every row up to G3's file limit,
 * in the reader's language (`locale=`, else the locale cookie).
 */
export async function reportAnswer(
  key: ReportKey,
  search: URLSearchParams,
  user: Parameters<typeof runReport>[2],
  cookies?: Cookies,
): Promise<Response> {
  const format = search.get("format");
  const file = format === "csv" || format === "pdf";
  const { result, query, clock } = await runReport(key, search, user, file ? EXPORT_MAX_ROWS : SCREEN_MAX_ROWS);
  if (!file) return successResponse(result);
  const locale = fileLocale(query.locale, cookies);
  const t = reportTranslator(await serverTranslate(locale));
  const branches = result.locationId ? await visibleBranches({ locationIds: null, registerIds: null }) : [];
  const doc = reportToDocument(result, {
    t,
    locale,
    timezone: clock.timezone,
    direction: getLocaleDirection(locale),
    businessName: clock.businessName,
    branchName: branches.find((branch) => branch._id === result.locationId)?.name ?? null,
    generatedAt: formatInstant(clock.now.toISOString(), locale, clock.timezone),
  });
  return exportReport(doc, format, { landscape: reportEntry(key).landscape });
}
