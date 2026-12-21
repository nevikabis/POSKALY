import * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createCategory, listCategories } from "@/lib/catalog/categories";
import { CategoryInputSchema } from "@/lib/catalog/category-schema";

const ListSchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
});

/** GET /api/categories — every category, flat in tree order, with its path and depth. */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "categories:list", preset: "lenient" } },
  async ({ request }) => {
    const { search, status } = validateQuery(request, ListSchema);
    return successResponse({ categories: await listCategories({ search, status }) });
  },
);

/** POST /api/categories — a new category, up to three levels deep. */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.create",
    rateLimit: { action: "categories:create", preset: "moderate" },
    idempotency: { routeId: "categories.create" },
  },
  async ({ request, session, permissions }) => {
    const input = await validateBody(request, CategoryInputSchema);
    // A category's loyalty % is the rates' (settings.loyalty), not every product editor's.
    if (!hasPermission(permissions, "settings.loyalty")) delete input.loyaltyEarnPercent;
    return createdResponse({ category: await createCategory(input, createAuditContext(request, session)) });
  },
);
