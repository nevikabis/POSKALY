import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { taxReport } from "@/lib/accounting/statements/tax-report";
import { taxReportDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { TaxReportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/statements/tax?period=|from=&to=&location=&format=json|csv|pdf&locale=
 * — output and input tax by month and rate, the net, and the exempt sales.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.taxReport, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, TaxReportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const result = await taxReport(viewer.scope, { from: period.from, to: period.to, locationId: query.location ?? null });
    return statementAnswer(
      { ...result, period: period.key },
      { format: query.format, locale: query.locale, cookies: request.cookies, scope: viewer.scope, toDocument: taxReportDocument },
    );
  },
);
