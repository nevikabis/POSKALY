import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { customerStatement } from "@/lib/receivables/statements";
import { customerStatementDocument } from "@/lib/accounting/statements/party-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { PartyStatementExportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/statements/customers/{id}?from=&to=&format=csv|pdf&locale=
 * — G2's customer statement (lib/receivables/statements.ts) as a file.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: STATEMENT_PERMISSIONS.customerStatement, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, params, session }) => {
    const query = validateQuery(request, PartyStatementExportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const statement = await customerStatement(params.id, viewer, { fromDay: query.from ?? null, toDay: query.to ?? null });
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: null,
      build: (ctx) => customerStatementDocument(statement, ctx),
    });
  },
);
