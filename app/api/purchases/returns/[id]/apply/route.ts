import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { applyPurchaseReturnCredit } from "@/lib/purchasing/purchase-returns";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { ApplyReturnCreditSchema } from "@/lib/purchasing/purchasing-schemas";

/** POST /api/purchases/returns/{id}/apply — takes what a return's credit left off the supplier's open bills. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:returns:apply", preset: "moderate" },
    idempotency: { routeId: "purchases.returns.apply", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, ApplyReturnCreditSchema);
    const purchaseReturn = await applyPurchaseReturnCredit(params.id, input, purchasingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ return: purchaseReturn });
  },
);
