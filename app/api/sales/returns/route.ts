import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { listReturns } from "@/lib/sales/sale-read";

const QuerySchema = z.object({
  search: z.string().max(200).optional(),
  locationId: z.string().max(64).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const asDate = (value?: string) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** GET /api/sales/returns — returns inside the viewer's branches (`sales.view`). */
export const GET = withApi(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, QuerySchema);
    return successResponse(await listReturns({ ...query, from: asDate(query.from), to: asDate(query.to) }, saleViewerOf(session.user).scope));
  },
);
