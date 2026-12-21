import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { acceptQuotation, quotationActorOf } from "@/lib/sales/quotations/quotations";

/** POST /api/sales/quotations/{id}/accept — the customer said yes. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:status", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.accept" },
  },
  async ({ request, params, session }) => successResponse({ quotation: await acceptQuotation(params.id, quotationActorOf(request, session)) }),
);
