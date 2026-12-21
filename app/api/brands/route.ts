import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createBrand, listBrands } from "@/lib/catalog/brands";
import { BrandInputSchema } from "@/lib/catalog/category-schema";

const ListSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "inactive"]).optional(),
  sortBy: z.string().max(40).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

/** GET /api/brands — brands, paged, with their product counts. */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "brands:list", preset: "lenient" } },
  async ({ request }) => successResponse(await listBrands(validateQuery(request, ListSchema))),
);

/** POST /api/brands — a new brand. */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.create",
    rateLimit: { action: "brands:create", preset: "moderate" },
    idempotency: { routeId: "brands.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, BrandInputSchema);
    return createdResponse({ brand: await createBrand(input, createAuditContext(request, session)) });
  },
);
