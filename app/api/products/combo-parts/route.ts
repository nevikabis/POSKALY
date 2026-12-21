import * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { searchComboParts } from "@/lib/products/combo-store";

const ComboPartsQuerySchema = z.object({
  search: z.string().trim().max(100).default(""),
  /** The combo being edited, which cannot hold itself. */
  exclude: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
});

/**
 * GET /api/products/combo-parts?search= — what the combo editor may put in a
 * combo (docs/COMBO_PLAN.md §4.7): goods and services not archived, one
 * entry per variant, with the unit and list price (and the cost, for
 * `products.view_cost`).
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:combo-parts", preset: "lenient" } },
  async ({ request, permissions }) => {
    const { search, exclude } = validateQuery(request, ComboPartsQuerySchema);
    const items = await searchComboParts(search, { canViewCost: hasPermission(permissions, "products.view_cost"), excludeId: exclude ?? null });
    return successResponse({ items });
  },
);
