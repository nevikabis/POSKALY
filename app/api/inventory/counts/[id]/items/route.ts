import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { addCountItems } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { CountItemsSchema } from "@/lib/inventory/inventory-schemas";

/** POST /api/inventory/counts/{id}/items — adds items to the sheet at what the branch holds now. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.count", rateLimit: { action: "inventory:counts:items", preset: "lenient" } },
  async ({ request, params, session }) => {
    const { items } = await validateBody(request, CountItemsSchema);
    return successResponse({ count: await addCountItems(params.id, items, inventoryActorOf(request, session)) });
  },
);
