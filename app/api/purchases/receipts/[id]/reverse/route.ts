import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { reverseGoodsReceipt } from "@/lib/purchasing/goods-receipts";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { PurchaseReversalSchema } from "@/lib/purchasing/purchasing-schemas";

/**
 * POST /api/purchases/receipts/{id}/reverse — undoes a goods receipt entered
 * by mistake, while nothing on it is billed or returned: its units leave
 * stock, its order's lines are due again and the books get its reversal. Once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "purchases:receipts:reverse", preset: "moderate" },
    idempotency: { routeId: "purchases.receipts.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, PurchaseReversalSchema);
    return successResponse({ receipt: await reverseGoodsReceipt(params.id, body, purchasingActorOf(request, session)) });
  },
);
