import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { extendQuotation, QuotationExtendSchema, quotationActorOf } from "@/lib/sales/quotations/quotations";

/** POST /api/sales/quotations/{id}/extend — a new last day (`validUntil`), the prices kept. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:status", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.extend" },
  },
  async ({ request, params, session }) => {
    const { validUntil } = await validateBody(request, QuotationExtendSchema);
    return successResponse({ quotation: await extendQuotation(params.id, validUntil, quotationActorOf(request, session)) });
  },
);
