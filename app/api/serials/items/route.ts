import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { serialItems } from "@/lib/inventory/serial-lists";

const ItemsQuerySchema = z.object({
  ids: z
    .string()
    .trim()
    .max(25 * 300)
    .transform((value) => value.split(",").filter((id) => /^[0-9a-f]{24}$/i.test(id)).slice(0, 300)),
});

/**
 * GET /api/serials/items?ids=a,b — CRM 2 P35 (X2-B): which of these items
 * keep serial numbers, with their warranty months, so a stock screen asks
 * for serials only on their lines.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["inventory.view", "inventory.adjust", "inventory.approve", "inventory.transfer", "inventory.count", "purchasing.receive", "purchasing.return"],
    rateLimit: { action: "inventory:serials:items", preset: "lenient" },
  },
  async ({ request }) => {
    const { ids } = validateQuery(request, ItemsQuerySchema);
    return successResponse({ items: await serialItems(ids) });
  },
);
