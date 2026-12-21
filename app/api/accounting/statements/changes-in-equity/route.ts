import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { changesInEquity } from "@/lib/accounting/statements/changes-in-equity";
import { changesInEquityDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { ChangesInEquityQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { wideLayout } from "@/lib/accounting/statements/statement-columns";

/**
 * GET /api/accounting/statements/changes-in-equity?period=|from=&to=&location=&view=total|months|previous|last_year&format=json|csv|pdf&locale=
 * — the owner's stake at the start, the period's profit, the money the owner put in and took out, the stake at the end.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ChangesInEquityQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const result = await changesInEquity(viewer.scope, { from: period.from, to: period.to, locationId: query.location ?? null, view: query.view });
    return statementAnswer(
      { ...result, period: period.key },
      {
        format: query.format,
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        toDocument: changesInEquityDocument,
        landscape: wideLayout(result.layout),
      },
    );
  },
);
