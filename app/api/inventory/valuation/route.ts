import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { recordId } from "@/lib/inventory/inventory-schemas";
import { stockValuation } from "@/lib/inventory/valuation";

const QuerySchema = z.object({
  groupBy: z.enum(["location", "category"]).default("location"),
  location: recordId.optional(),
});

/**
 * GET /api/inventory/valuation — Σ on hand × average cost by branch or by
 * category, in the caller's branches. Needs `products.view_cost` as well.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:valuation", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, QuerySchema);
    return successResponse(await stockValuation({ groupBy: query.groupBy, locationId: query.location }, inventoryViewerOf(session.user)));
  },
);
