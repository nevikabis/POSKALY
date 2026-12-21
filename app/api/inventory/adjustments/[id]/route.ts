import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getStockAdjustment } from "@/lib/inventory/adjustments";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";

/** GET /api/inventory/adjustments/{id} — 404 outside the caller's branches. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:adjustments:read", preset: "lenient" } },
  async ({ params, session }) =>
    successResponse({ adjustment: await getStockAdjustment(params.id, inventoryViewerOf(session.user)) }),
);
