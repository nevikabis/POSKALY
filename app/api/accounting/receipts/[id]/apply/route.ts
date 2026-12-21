import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ApplyAdvanceSchema } from "@/lib/accounting/money-schemas";
import { applyCustomerAdvance } from "@/lib/receivables/customer-receipts";

/** POST /api/accounting/receipts/{id}/apply — puts a receipt's advance on the customer's open dues; the same Idempotency-Key applies once. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "sales.receipt",
    rateLimit: { action: "accounting:receipts:apply", preset: "moderate" },
    idempotency: { routeId: "accounting.receipts.apply", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ApplyAdvanceSchema);
    const receipt = await applyCustomerAdvance(params.id, body, accountingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ receipt });
  },
);
