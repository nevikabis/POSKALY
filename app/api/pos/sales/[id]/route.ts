import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadAccessibleSale } from "@/lib/sales/sale-access";
import { saleDetail } from "@/lib/sales/sale-read";

/** GET /api/pos/sales/[id] — one of the register's sales, with its lines, tenders and returns. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales:read", preset: "lenient" } },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    return successResponse(await saleDetail(await loadAccessibleSale(params.id, actor.viewer.scope)));
  },
);
