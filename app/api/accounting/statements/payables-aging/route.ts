import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { payablesAging } from "@/lib/payables/statements";
import { payablesAgingDocument } from "@/lib/accounting/statements/party-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { AgingExportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/statements/payables-aging?location=&party=&format=csv|pdf&locale=
 * — G2's payables aging (lib/payables/statements.ts) as a file.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.payablesAging, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, AgingExportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const aging = await payablesAging(viewer, { locationId: query.location ?? null, supplierId: query.party ?? null });
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => payablesAgingDocument(aging, ctx),
      landscape: true,
    });
  },
);
