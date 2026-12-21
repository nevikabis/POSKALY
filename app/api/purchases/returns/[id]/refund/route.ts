import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { recordPurchaseReturnRefund } from "@/lib/purchasing/purchase-returns";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { RecordSupplierRefundSchema } from "@/lib/purchasing/purchasing-schemas";

/** POST /api/purchases/returns/{id}/refund — money the supplier paid back for what a return's credit left. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:returns:refund", preset: "moderate" },
    idempotency: { routeId: "purchases.returns.refund", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, RecordSupplierRefundSchema);
    const purchaseReturn = await recordPurchaseReturnRefund(params.id, input, purchasingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ return: purchaseReturn });
  },
);
