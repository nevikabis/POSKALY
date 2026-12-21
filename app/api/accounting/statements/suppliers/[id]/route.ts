import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { supplierStatement } from "@/lib/payables/statements";
import { supplierStatementDocument } from "@/lib/accounting/statements/party-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { PartyStatementExportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/statements/suppliers/{id}?from=&to=&format=csv|pdf&locale=
 * — G2's supplier statement (lib/payables/statements.ts) as a file.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: STATEMENT_PERMISSIONS.supplierStatement, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, params, session }) => {
    const query = validateQuery(request, PartyStatementExportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const statement = await supplierStatement(params.id, viewer, { fromDay: query.from ?? null, toDay: query.to ?? null });
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: null,
      build: (ctx) => supplierStatementDocument(statement, ctx),
    });
  },
);
