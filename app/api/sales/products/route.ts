import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { listPOSProducts } from "@/lib/pos/list-products";
import { POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";

/**
 * GET /api/sales/products?locationId=&search=&ids= — the catalogue at a
 * branch for a back-office invoice (`sales.create`) or a quotation
 * (`quotations.create`): the same list the till
 * reads (lib/pos/list-products.ts), with the branch's stock and tax group,
 * keyed by branch rather than register. Combos come with their parts and
 * how many the branch can make (docs/COMBO_PLAN.md §4.4).
 */
export const GET = withApi(
  { auth: "user", permission: ["sales.create", "quotations.create"], rateLimit: { action: "sales:products", preset: "lenient" } },
  async ({ request, session }) => {
    const { searchParams } = new URL(request.url);
    const locationId = searchParams.get("locationId") || "";
    if (!locationId) throw new ValidationError("Choose a branch");
    if (!canAccessLocation(scopeOf(session.user), locationId)) throw new AuthorizationError("You do not have access to this branch");
    const idsParam = searchParams.get("ids");
    const ids = idsParam ? idsParam.split(",").map((id) => id.trim()).filter(Boolean).slice(0, POS_PRODUCT_PAGE_SIZE) : undefined;
    return successResponse(
      await listPOSProducts({
        locationId,
        ids,
        search: searchParams.get("search") || "",
        limit: Math.min(POS_PRODUCT_PAGE_SIZE, Number(searchParams.get("limit")) || 30),
      }),
    );
  },
);
