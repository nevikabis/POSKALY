import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { TaxSettlementListQuerySchema, TaxSettlementSchema } from "@/lib/accounting/tax-settlement-schemas";
import { createTaxSettlement, listTaxSettlements, previewTaxSettlement } from "@/lib/accounting/tax-settlements";

/**
 * GET /api/accounting/tax-settlements?from=&to=&preview= — G15: the tax
 * settlements whose period ends in the range, newest first; with `preview`, what
 * settling through that day would clear.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:tax-settlements:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, TaxSettlementListQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const [settlements, preview] = await Promise.all([
      listTaxSettlements({ from: query.from, to: query.to }, viewer),
      query.preview ? previewTaxSettlement(query.preview, viewer) : null,
    ]);
    return successResponse({ settlements, preview });
  },
);

/** POST /api/accounting/tax-settlements — G15: a tax period settled; the same Idempotency-Key records it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:tax-settlements:create", preset: "moderate" },
    idempotency: { routeId: "accounting.tax-settlements.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, TaxSettlementSchema);
    const settlement = await createTaxSettlement(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ settlement });
  },
);
