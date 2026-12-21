import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { ReorderLevelSchema } from "@/lib/inventory/inventory-schemas";
import { setStockLevelReorderPoint } from "@/lib/inventory/stock-ledger-reorder";

/** PUT /api/inventory/reorder-level — a branch's own reorder point for one item (null puts it back on the default). */
export const PUT = withApi(
  { auth: "user", permission: "inventory.adjust", rateLimit: { action: "inventory:reorder-level", preset: "moderate" } },
  async ({ request, session }) =>
    successResponse({
      level: await setStockLevelReorderPoint(await validateBody(request, ReorderLevelSchema), inventoryActorOf(request, session)),
    }),
);
