import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { getPurchaseOrder, updateDraftPurchaseOrder } from "@/lib/purchasing/purchase-orders";
import { purchasingActorOf, purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { PurchaseOrderInputSchema } from "@/lib/purchasing/purchasing-schemas";

/** GET /api/purchases/orders/{id} — the order with its lines, receipts and history. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:orders:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ order: await getPurchaseOrder(params.id, purchasingViewerOf(session.user)) }),
);

/** PUT /api/purchases/orders/{id} — edits a draft. */
export const PUT = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.create",
    rateLimit: { action: "purchases:orders:update", preset: "moderate" },
    idempotency: { routeId: "purchases.orders.update" },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, PurchaseOrderInputSchema);
    return successResponse({ order: await updateDraftPurchaseOrder(params.id, input, purchasingActorOf(request, session)) });
  },
);
