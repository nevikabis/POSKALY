import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { MovementListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { listStockMovements } from "@/lib/inventory/stock-movements";

/**
 * GET /api/inventory/movements — the stock ledger, newest first, with a
 * `cursor` for the next page. Filter by product, variant, branch, kind or
 * `oversold=1`. Unit cost only for `products.view_cost`.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:movements", preset: "lenient" } },
  async ({ request, session }) =>
    successResponse(await listStockMovements(validateQuery(request, MovementListQuerySchema), inventoryViewerOf(session.user))),
);
