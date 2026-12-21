import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { approveStockCount } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";

/** POST /api/inventory/counts/{id}/approve — applies a submitted count (inventory.approve when the business asks for approval). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["inventory.count", "inventory.approve"],
    rateLimit: { action: "inventory:counts:approve", preset: "moderate" },
    idempotency: { routeId: "inventory.counts.approve" },
  },
  async ({ request, params, session }) => successResponse({ count: await approveStockCount(params.id, inventoryActorOf(request, session)) }),
);
