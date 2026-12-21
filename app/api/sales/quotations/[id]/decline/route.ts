import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { declineQuotation, QuotationDeclineSchema, quotationActorOf } from "@/lib/sales/quotations/quotations";

/** POST /api/sales/quotations/{id}/decline — the customer said no; `reason`, if they said why. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:status", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.decline" },
  },
  async ({ request, params, session }) => {
    const { reason } = await validateBody(request, QuotationDeclineSchema);
    return successResponse({ quotation: await declineQuotation(params.id, quotationActorOf(request, session), reason) });
  },
);
