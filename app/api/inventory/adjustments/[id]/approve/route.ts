import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { approveStockAdjustment } from "@/lib/inventory/adjustments";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { DecisionSchema } from "@/lib/inventory/inventory-schemas";

/** POST /api/inventory/adjustments/{id}/approve — applies a pending adjustment. 409 when the stock no longer covers it. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.approve",
    rateLimit: { action: "inventory:adjustments:approve", preset: "moderate" },
    idempotency: { routeId: "inventory.adjustments.approve" },
  },
  async ({ request, params, session }) => {
    const { note, serials } = await validateBody(request, DecisionSchema);
    return successResponse({ adjustment: await approveStockAdjustment(params.id, inventoryActorOf(request, session), note, serials) });
  },
);
