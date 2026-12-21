import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteGlobalVariant, updateGlobalVariant } from "@/lib/catalog/global-variants";

const UpdateTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(["text", "color"]),
    isActive: z.boolean(),
    position: z.number().int().min(0).max(100000),
    values: z
      .array(
        z.object({
          _id: z.string().max(64).optional(),
          value: z.string().trim().max(100),
          colorCode: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
        }),
      )
      .max(100),
    /** The `updatedAt` (ms) the editor read: pins the save (lib/catalog/edit-version.ts). */
    version: z.number().int().min(0),
  })
  .partial();

/**
 * PUT /api/global-variants/{id} — a template's changes never reach products
 * already using it. With `version` (the `updatedAt` the editor read), 412 when
 * the template was saved by someone else since; a reorder or an on/off switch
 * sends none.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "global-variants:update", preset: "moderate" } },
  async ({ request, params, session }) => {
    const { version, ...input } = await validatePartialBody(request, UpdateTemplateSchema);
    return successResponse({
      variant: await updateGlobalVariant(params.id, input, createAuditContext(request, session), { expectedVersion: version }),
    });
  },
);

/** DELETE /api/global-variants/{id} */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "products.delete", rateLimit: { action: "global-variants:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    await deleteGlobalVariant(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
