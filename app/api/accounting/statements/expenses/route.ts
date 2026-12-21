import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { expensesByCategory } from "@/lib/accounting/statements/statements";
import { expensesDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { ExpenseReportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { wideLayout } from "@/lib/accounting/statements/statement-columns";

/**
 * GET /api/accounting/statements/expenses?period=|from=&to=&location=&view=total|branches|months|previous|last_year&costOfSales=1&format=json|csv|pdf&locale=
 * — what was spent in a period, by expense account.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ExpenseReportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const result = await expensesByCategory(viewer.scope, {
      from: period.from,
      to: period.to,
      locationId: query.location ?? null,
      view: query.view,
      includeCostOfSales: query.costOfSales,
    });
    return statementAnswer(
      { ...result, period: period.key },
      {
        format: query.format,
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        toDocument: expensesDocument,
        landscape: wideLayout(result.layout),
      },
    );
  },
);
