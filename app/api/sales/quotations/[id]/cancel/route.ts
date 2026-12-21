import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { cancelQuotation, QuotationNoteSchema, quotationActorOf } from "@/lib/sales/quotations/quotations";

/** POST /api/sales/quotations/{id}/cancel — withdraws it before it is sold; `note`, why. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.cancel",
    rateLimit: { action: "sales:quotations:status", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.cancel" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, QuotationNoteSchema);
    return successResponse({ quotation: await cancelQuotation(params.id, quotationActorOf(request, session), note) });
  },
);
