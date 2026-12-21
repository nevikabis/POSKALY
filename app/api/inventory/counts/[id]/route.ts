import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getStockCount } from "@/lib/inventory/counts";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";

/** GET /api/inventory/counts/{id} — the count sheet; 404 outside the caller's branches. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:counts:read", preset: "lenient" } },
  async ({ params, session }) => successResponse({ count: await getStockCount(params.id, inventoryViewerOf(session.user)) }),
);
