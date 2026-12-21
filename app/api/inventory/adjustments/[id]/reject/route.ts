import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { rejectStockAdjustment } from "@/lib/inventory/adjustments";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { DecisionSchema } from "@/lib/inventory/inventory-schemas";

/** POST /api/inventory/adjustments/{id}/reject — turns a pending adjustment down; nothing moves. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.approve",
    rateLimit: { action: "inventory:adjustments:reject", preset: "moderate" },
    idempotency: { routeId: "inventory.adjustments.reject" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, DecisionSchema);
    return successResponse({ adjustment: await rejectStockAdjustment(params.id, inventoryActorOf(request, session), note) });
  },
);
