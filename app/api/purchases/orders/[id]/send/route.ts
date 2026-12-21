import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { sendPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";

/** POST /api/purchases/orders/{id}/send — sends a draft (sending is approving it). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.approve",
    rateLimit: { action: "purchases:orders:status", preset: "moderate" },
    idempotency: { routeId: "purchases.orders.send" },
  },
  async ({ request, params, session }) => successResponse({ order: await sendPurchaseOrder(params.id, purchasingActorOf(request, session)) }),
);
