import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { LedgerQuerySchema } from "@/lib/accounting/accounting-schemas";
import { generalLedger } from "@/lib/accounting/journal-read";
import { generalLedgerDocument } from "@/lib/accounting/ledger-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { EXPORT_MAX_ROWS } from "@/lib/exports/report-document";

/**
 * GET /api/accounting/ledger?account=&from=&to=&location=&format=json|csv|pdf&locale=
 * — one account's lines with the opening and running balance; a file carries
 * every line of the period (up to the export limit), not one page.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:ledger", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, LedgerQuerySchema);
    const viewer = accountingViewerOf(session.user);
    if (query.format === "json") return successResponse(await generalLedger(query, viewer));
    const ledger = await generalLedger({ ...query, page: 1, limit: EXPORT_MAX_ROWS }, viewer);
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => generalLedgerDocument(ledger, ctx),
      landscape: true,
    });
  },
);
