import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { cashFlow } from "@/lib/accounting/statements/cash-flow";
import { cashFlowDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { CashFlowQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { wideLayout } from "@/lib/accounting/statements/statement-columns";

/**
 * GET /api/accounting/statements/cash-flow?period=|from=&to=&location=&view=total|months|previous|last_year&format=json|csv|pdf&locale=
 * — where the period's cash came from and went: day-to-day trading, fixed assets, the owner and loans.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, CashFlowQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const result = await cashFlow(viewer.scope, { from: period.from, to: period.to, locationId: query.location ?? null, view: query.view });
    return statementAnswer(
      { ...result, period: period.key },
      {
        format: query.format,
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        toDocument: cashFlowDocument,
        landscape: wideLayout(result.layout),
      },
    );
  },
);
