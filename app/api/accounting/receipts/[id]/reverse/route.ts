import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseCustomerReceipt } from "@/lib/receivables/customer-receipts";

/**
 * POST /api/accounting/receipts/{id}/reverse — undoes a receipt (a bounced
 * cheque): its sales owe again and the books get its mirror. Once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:receipts:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.receipts.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ receipt: await reverseCustomerReceipt(params.id, body, accountingActorOf(request, session)) });
  },
);
