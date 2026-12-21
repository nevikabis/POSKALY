import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteBrand, getBrand, updateBrand } from "@/lib/catalog/brands";
import { EditVersionSchema, UpdateBrandSchema } from "@/lib/catalog/category-schema";

const EditBrandSchema = UpdateBrandSchema.extend(EditVersionSchema.shape);

/** GET /api/brands/{id} */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "products.view", rateLimit: { action: "brands:read", preset: "lenient" } },
  async ({ params }) => successResponse({ brand: await getBrand(params.id) }),
);

/**
 * PUT /api/brands/{id} — only the fields sent. With `version` (the
 * `updatedAt` the form read), 412 when the brand was saved by someone else since.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "brands:update", preset: "moderate" } },
  async ({ request, params, session }) => {
    const { version, ...input } = await validatePartialBody(request, EditBrandSchema);
    return successResponse({
      brand: await updateBrand(params.id, input, createAuditContext(request, session), { expectedVersion: version }),
    });
  },
);

/** DELETE /api/brands/{id} — refused (409) while products carry it. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "products.delete", rateLimit: { action: "brands:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    await deleteBrand(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
