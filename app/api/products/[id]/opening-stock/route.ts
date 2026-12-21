import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { ProductOpeningStockSchema } from "@/lib/inventory/product-opening-input";
import { openProductStock } from "@/lib/inventory/product-opening-stock";

/**
 * POST /api/products/{id}/opening-stock — opening stock for a product that
 * already exists, at branches where it has no stock history yet: the CSV
 * import's movements and journal for one product, "as of" a day. All lines or
 * none. The same Idempotency-Key again is a replay.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.adjust",
    rateLimit: { action: "inventory:opening:product", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "inventory.opening.product" },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, ProductOpeningStockSchema);
    const summary = await openProductStock(params.id, input, inventoryActorOf(request, session), {
      requestKey: request.headers.get("idempotency-key")?.trim() || undefined,
    });
    return successResponse({ openingStock: summary });
  },
);
