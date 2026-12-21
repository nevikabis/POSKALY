import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { cancelStockCount } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";

/** POST /api/inventory/counts/{id}/cancel — drops an open count; nothing moves. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: ["inventory.count", "inventory.approve"], rateLimit: { action: "inventory:counts:cancel", preset: "moderate" } },
  async ({ request, params, session }) => successResponse({ count: await cancelStockCount(params.id, inventoryActorOf(request, session)) }),
);
