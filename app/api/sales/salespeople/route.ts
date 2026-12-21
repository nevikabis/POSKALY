import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { AuthorizationError } from "@/lib/api/errors";
import { validateQuery } from "@/lib/api/validate";
import { canAccessLocation } from "@/lib/access/scope";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { listSalespeople } from "@/lib/sales/salesperson";

const QuerySchema = z.object({ locationId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id") });

/**
 * GET /api/sales/salespeople?locationId= — G12: the active team at a branch,
 * for the salesperson picker on the till, the back-office sale form
 * (`sales.create`) and the quotation form (`quotations.create`); names only.
 */
export const GET = withApi(
  { auth: "user", permission: ["sales.create", "quotations.create"], rateLimit: { action: "sales:salespeople", preset: "lenient" } },
  async ({ request, session }) => {
    const { locationId } = validateQuery(request, QuerySchema);
    if (!canAccessLocation(saleViewerOf(session.user).scope, locationId)) throw new AuthorizationError("You do not have access to this branch");
    return successResponse({ salespeople: await listSalespeople(locationId) });
  },
);
