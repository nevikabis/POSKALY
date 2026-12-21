import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { cashBook } from "@/lib/accounting/statements/cash-book";
import { cashBookDocument } from "@/lib/accounting/statements/statement-documents";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { periodOf, statementAnswer } from "@/lib/accounting/statements/statement-request";
import { CashBookQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import { EXPORT_MAX_ROWS } from "@/lib/exports/report-document";

/**
 * GET /api/accounting/statements/cash-book?period=|from=&to=&location=&account=&page=&limit=&format=json|csv|pdf&locale=
 * — every cash and bank account's brought forward, money in, money out and
 * carried forward; with `account`, that account's lines (a file carries all
 * of them, up to the export limit).
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.statements, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, CashBookQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const period = periodOf(query, await statementContext());
    const file = query.format !== "json";
    const result = await cashBook(viewer.scope, {
      from: period.from,
      to: period.to,
      locationId: query.location ?? null,
      accountId: query.account ?? null,
      page: file ? 1 : query.page,
      limit: file ? EXPORT_MAX_ROWS : query.limit,
    });
    return statementAnswer(
      { ...result, period: period.key },
      {
        format: query.format,
        locale: query.locale,
        cookies: request.cookies,
        scope: viewer.scope,
        toDocument: cashBookDocument,
        landscape: Boolean(result.detail),
      },
    );
  },
);
