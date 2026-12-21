import { hasPermission } from "@/lib/access/permissions";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteCategory, getCategory, updateCategory } from "@/lib/catalog/categories";
import { EditVersionSchema, UpdateCategorySchema } from "@/lib/catalog/category-schema";

const EditCategorySchema = UpdateCategorySchema.extend(EditVersionSchema.shape);

/** GET /api/categories/{id} */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "products.view", rateLimit: { action: "categories:read", preset: "lenient" } },
  async ({ params }) => successResponse({ category: await getCategory(params.id) }),
);

/**
 * PUT /api/categories/{id} — only the fields sent; a move keeps the tree three
 * levels deep. With `version` (the `updatedAt` the form read), 412 when the
 * category was saved by someone else since.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "categories:update", preset: "moderate" } },
  async ({ request, params, session, permissions }) => {
    const { version, ...input } = await validatePartialBody(request, EditCategorySchema);
    // A category's loyalty % is the rates' (settings.loyalty), not every product editor's: left as it is.
    if (!hasPermission(permissions, "settings.loyalty")) delete input.loyaltyEarnPercent;
    return successResponse({
      category: await updateCategory(params.id, input, createAuditContext(request, session), { expectedVersion: version }),
    });
  },
);

/** DELETE /api/categories/{id} — refused (409) while it holds subcategories or products. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "products.delete", rateLimit: { action: "categories:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    await deleteCategory(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
