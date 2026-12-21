import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createPurchaseOrder, listPurchaseOrders } from "@/lib/purchasing/purchase-orders";
import { purchasingActorOf, purchasingViewerOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { CreatePurchaseOrderSchema, PurchaseOrderListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

/** GET /api/purchases/orders — purchase orders at the caller's branches, newest first. */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:orders:list", preset: "lenient" } },
  async ({ request, session }) =>
    successResponse(await listPurchaseOrders(validateQuery(request, PurchaseOrderListQuerySchema), purchasingViewerOf(session.user))),
);

/**
 * POST /api/purchases/orders — a new order, as a draft or sent at once
 * (sending needs `purchasing.approve`). A retry with the same Idempotency-Key
 * gets the first order back.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.create",
    rateLimit: { action: "purchases:orders:create", preset: "moderate" },
    idempotency: { routeId: "purchases.orders.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreatePurchaseOrderSchema);
    const order = await createPurchaseOrder(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return createdResponse({ order });
  },
);
