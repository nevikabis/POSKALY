import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteUnit, getUnit, updateUnit } from "@/lib/catalog/units";
import { EditVersionSchema, UpdateUnitSchema } from "@/lib/catalog/category-schema";

const EditUnitSchema = UpdateUnitSchema.extend(EditVersionSchema.shape);

/** GET /api/units/{id} */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "products.view", rateLimit: { action: "units:read", preset: "lenient" } },
  async ({ params }) => successResponse({ unit: await getUnit(params.id) }),
);

/**
 * PUT /api/units/{id} — decimals may grow, never shrink while products use the
 * unit. With `version` (the `updatedAt` the dialog read), 412 when the unit was
 * saved by someone else since.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "units:update", preset: "moderate" } },
  async ({ request, params, session }) => {
    const { version, ...input } = await validatePartialBody(request, EditUnitSchema);
    return successResponse({
      unit: await updateUnit(params.id, input, createAuditContext(request, session), { expectedVersion: version }),
    });
  },
);

/** DELETE /api/units/{id} — refused (409) while products use it. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "products.delete", rateLimit: { action: "units:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    await deleteUnit(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
