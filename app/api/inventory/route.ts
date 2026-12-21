import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { fetchInventoryList } from "@/lib/inventory/inventory-list";
import { InventoryListQuerySchema } from "@/lib/inventory/inventory-schemas";

/**
 * GET /api/inventory — one row per sellable item with the units on hand at
 * the chosen branch (or across the branches the caller may see). Cost and
 * value only for `products.view_cost`.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:list", preset: "lenient" } },
  async ({ request, session }) =>
    successResponse(await fetchInventoryList(validateQuery(request, InventoryListQuerySchema), inventoryViewerOf(session.user))),
);
