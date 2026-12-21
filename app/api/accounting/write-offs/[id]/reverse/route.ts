import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseCustomerWriteOff } from "@/lib/receivables/customer-write-offs";

/**
 * POST /api/accounting/write-offs/{id}/reverse — Money review gap 1: undoes a
 * write-off (every due it took off owes that amount again; the books get its
 * mirror, dated now). Once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:write-offs:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.write-offs.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ writeOff: await reverseCustomerWriteOff(params.id, body, accountingActorOf(request, session)) });
  },
);
