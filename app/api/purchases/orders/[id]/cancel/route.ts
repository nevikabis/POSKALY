import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { cancelPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { PurchaseNoteSchema } from "@/lib/purchasing/purchasing-schemas";

/**
 * POST /api/purchases/orders/{id}/cancel — before anything arrived: a draft by
 * whoever may create orders, a sent order by an approver (the service decides).
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["purchasing.create", "purchasing.approve"],
    rateLimit: { action: "purchases:orders:status", preset: "moderate" },
    idempotency: { routeId: "purchases.orders.cancel" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, PurchaseNoteSchema);
    return successResponse({ order: await cancelPurchaseOrder(params.id, purchasingActorOf(request, session), note) });
  },
);
