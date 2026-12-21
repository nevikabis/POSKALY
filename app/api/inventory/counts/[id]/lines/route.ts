import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { setCountedQuantities } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { CountLinesSchema } from "@/lib/inventory/inventory-schemas";

/** PATCH /api/inventory/counts/{id}/lines — counted figures for some lines (null clears one). */
export const PATCH = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.count", rateLimit: { action: "inventory:counts:lines", preset: "lenient" } },
  async ({ request, params, session }) => {
    const { lines } = await validateBody(request, CountLinesSchema);
    return successResponse({ count: await setCountedQuantities(params.id, lines, inventoryActorOf(request, session)) });
  },
);
