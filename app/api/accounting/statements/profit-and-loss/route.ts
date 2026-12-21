import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { profitAndLoss } from "@/lib/accounting/statements/statements";
import { profitAndLossDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { ProfitAndLossQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { wideLayout } from "@/lib/accounting/statements/statement-columns";

/**
 * GET /api/accounting/statements/profit-and-loss?period=|from=&to=&location=&view=total|branches|months|previous|last_year&format=json|csv|pdf&locale=
 * — income less expense for a period, in the caller's branches. `byLocation=1` still reads as `view=branches`.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ProfitAndLossQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const result = await profitAndLoss(viewer.scope, {
      from: period.from,
      to: period.to,
      locationId: query.location ?? null,
      view: query.view,
      byLocation: query.byLocation,
    });
    return statementAnswer(
      { ...result, period: period.key },
      {
        format: query.format,
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        toDocument: profitAndLossDocument,
        landscape: wideLayout(result.layout),
      },
    );
  },
);
