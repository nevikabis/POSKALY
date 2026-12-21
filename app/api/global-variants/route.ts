import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createGlobalVariant, listGlobalVariants } from "@/lib/catalog/global-variants";

const TemplateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(["text", "color"]).optional(),
  isActive: z.boolean().optional(),
  values: z
    .array(
      z.object({
        _id: z.string().max(64).optional(),
        value: z.string().trim().max(100),
        colorCode: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
      }),
    )
    .max(100)
    .default([]),
});

/**
 * GET /api/global-variants — option templates: every one for the management
 * screen, or only the active ones (`?active=1`) for the product form's picker.
 */
export const GET = withApi(
  { auth: "user", permission: ["products.view", "products.create", "products.edit"], rateLimit: { action: "global-variants:list", preset: "lenient" } },
  async ({ request }) => {
    const { active } = validateQuery(request, z.object({ active: z.enum(["1", "true"]).optional() }));
    return successResponse({ variants: await listGlobalVariants({ activeOnly: Boolean(active) }) });
  },
);

/** POST /api/global-variants — a new option template, at the end of the list. */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.create",
    rateLimit: { action: "global-variants:create", preset: "moderate" },
    idempotency: { routeId: "global-variants.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, TemplateSchema);
    return createdResponse({ variant: await createGlobalVariant(input, createAuditContext(request, session)) });
  },
);
