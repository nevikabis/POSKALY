import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseCustomerAdvanceRefund } from "@/lib/receivables/customer-receipts";

/**
 * POST /api/accounting/receipts/{id}/refunds/{refundId}/reverse — Money
 * review gap 2: undoes one refund of a receipt's advance (the amount goes
 * back on the advance, its journal is reversed). Once.
 */
export const POST = withApi<{ id: string; refundId: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:receipts:refund-reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.receipts.refund.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ receipt: await reverseCustomerAdvanceRefund(params.id, params.refundId, body, accountingActorOf(request, session)) });
  },
);
