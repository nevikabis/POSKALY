import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { balanceSheet } from "@/lib/accounting/statements/statements";
import { balanceSheetDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { resolveAsOf } from "@/lib/accounting/statements/statement-period";
import { statementAnswer } from "@/lib/accounting/statements/statement-request";
import { BalanceSheetQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { wideLayout } from "@/lib/accounting/statements/statement-columns";

/**
 * GET /api/accounting/statements/balance-sheet?asOf=|preset=&location=&view=total|previous|last_year&format=json|csv|pdf&locale=
 * — what the business owns, owes and is worth on a day (beside a month or a year earlier, when asked).
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, BalanceSheetQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const ctx = await statementContext();
    const { asOf } = resolveAsOf(query, ctx.today, ctx.fiscalYearStart);
    const result = await balanceSheet(viewer.scope, { asOf, locationId: query.location ?? null, view: query.view });
    return statementAnswer(result, {
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      toDocument: balanceSheetDocument,
      landscape: wideLayout(result.layout),
    });
  },
);
