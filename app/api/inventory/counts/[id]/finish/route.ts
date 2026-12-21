import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { finishStockCount } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";

/**
 * POST /api/inventory/counts/{id}/finish — the counting is done: the variance
 * is applied at once, or the count waits for approval when Settings →
 * Inventory asks for it and the caller cannot give it.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.count",
    rateLimit: { action: "inventory:counts:finish", preset: "moderate" },
    idempotency: { routeId: "inventory.counts.finish" },
  },
  async ({ request, params, session }) => successResponse({ count: await finishStockCount(params.id, inventoryActorOf(request, session)) }),
);
