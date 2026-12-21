import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { LowStockOrderSchema } from "@/lib/inventory/inventory-schemas";
import { draftLowStockOrders } from "@/lib/inventory/low-stock-orders";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";

/**
 * POST /api/inventory/low-stock/order — draft purchase orders, one per
 * supplier and branch, for what the low-stock list's filters leave to order
 * (`inventory.view` and `purchasing.create`; nothing is sent). The
 * Idempotency-Key is required: the same key again returns the same drafts.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: ["inventory.view", "purchasing.create"],
    permissionMode: "all",
    rateLimit: { action: "inventory:low-stock:order", preset: "strict" },
    idempotency: { routeId: "inventory.lowStock.order", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, LowStockOrderSchema);
    const key = request.headers.get("idempotency-key")?.trim() ?? "";
    const result = await draftLowStockOrders(input, inventoryViewerOf(session.user), purchasingActorOf(request, session), `${session.user.id}:${key}`);
    return successResponse(result);
  },
);
