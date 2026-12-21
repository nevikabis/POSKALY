import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { AdvanceRefundSchema } from "@/lib/accounting/money-schemas";
import { refundCustomerAdvance } from "@/lib/receivables/customer-receipts";

/**
 * POST /api/accounting/receipts/{id}/refund — Money review gap 2: pays part
 * or all of a receipt's advance back to the customer out of a cash or bank
 * account. Money handed out: `accounting.transfers` here, and the service
 * also asks `sales.receipt`. A short cash account answers 409 CASH_SHORT
 * (`allowOverdraw` records it anyway, `accounting.journal`). The same
 * Idempotency-Key pays once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.transfers",
    rateLimit: { action: "accounting:receipts:refund", preset: "moderate" },
    idempotency: { routeId: "accounting.receipts.refund", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, AdvanceRefundSchema);
    const receipt = await refundCustomerAdvance(params.id, body, accountingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ receipt });
  },
);
