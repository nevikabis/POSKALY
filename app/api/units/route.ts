import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createUnit, listUnits } from "@/lib/catalog/units";
import { UnitInputSchema } from "@/lib/catalog/category-schema";

const ListSchema = z.object({ active: z.enum(["1", "true"]).optional() });

/** GET /api/units — every unit with how many products use it. */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "units:list", preset: "lenient" } },
  async ({ request }) => {
    const { active } = validateQuery(request, ListSchema);
    return successResponse({ units: await listUnits({ activeOnly: Boolean(active) }) });
  },
);

/** POST /api/units — a new unit of measure. */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.create",
    rateLimit: { action: "units:create", preset: "moderate" },
    idempotency: { routeId: "units.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, UnitInputSchema);
    return createdResponse({ unit: await createUnit(input, createAuditContext(request, session)) });
  },
);
