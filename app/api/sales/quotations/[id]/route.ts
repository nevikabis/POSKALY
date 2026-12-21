import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { getQuotation, QuotationInputSchema, quotationActorOf, quotationViewerOf, updateQuotation } from "@/lib/sales/quotations/quotations";

/** GET /api/sales/quotations/{id} — the quotation with its lines, its history and what the caller may do with it. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "quotations.view", rateLimit: { action: "sales:quotations:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ quotation: await getQuotation(params.id, quotationViewerOf(session.user)) }),
);

/**
 * PATCH /api/sales/quotations/{id} — edits it, priced again: a draft in
 * place; a sent or accepted one goes back to draft with its revision raised.
 */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:update", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.update" },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, QuotationInputSchema);
    return successResponse({ quotation: await updateQuotation(params.id, input, quotationActorOf(request, session)) });
  },
);
