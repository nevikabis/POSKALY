import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { quotationActorOf, sendQuotation } from "@/lib/sales/quotations/quotations";

/** POST /api/sales/quotations/{id}/send — marks a draft sent: the customer has it (emailing it is …/email). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:status", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.send" },
  },
  async ({ request, params, session }) => successResponse({ quotation: await sendQuotation(params.id, quotationActorOf(request, session)) }),
);
