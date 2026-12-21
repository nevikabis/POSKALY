import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { AgingQuerySchema } from "@/lib/accounting/money-schemas";
import { assertAsOfNotFuture, receivablesAging } from "@/lib/receivables/statements";
import { receivablesAgingDocument } from "@/lib/accounting/statements/party-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { AgingExportQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/statements/receivables-aging?location=&party=&asOf=&format=csv|pdf&locale=
 * — G2's receivables aging (lib/receivables/statements.ts) as a file, as of
 * today or a past day (`asOf`, Money review C2 item 1: the screen's own day).
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.receivablesAging, rateLimit: { action: "accounting:statements", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, AgingExportQuerySchema);
    const { asOf } = validateQuery(request, AgingQuerySchema);
    await assertAsOfNotFuture(asOf);
    const viewer = accountingViewerOf(session.user);
    const aging = await receivablesAging(viewer, { locationId: query.location ?? null, customerId: query.party ?? null, asOfDay: asOf ?? null });
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => receivablesAgingDocument(aging, ctx),
      landscape: true,
    });
  },
);
