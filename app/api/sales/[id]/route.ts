import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hasPermission } from "@/lib/access/permissions";
import { loadAccessibleSale, saleViewerOf } from "@/lib/sales/sale-access";
import { saleDetail } from "@/lib/sales/sale-read";

/** GET /api/sales/[id] — a sale with its lines, tenders and returns (`sales.view`, inside the viewer's branches; the lines' cost with `products.view_cost`). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:read", preset: "lenient" } },
  async ({ params, session }) =>
    successResponse(
      await saleDetail(await loadAccessibleSale(params.id, saleViewerOf(session.user).scope), {
        canViewCost: hasPermission(session.user.permissions, "products.view_cost"),
      }),
    ),
);
