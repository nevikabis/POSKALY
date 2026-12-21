import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { collectBalance } from "@/lib/sales/collect-balance";
import { loadAccessibleSale } from "@/lib/sales/sale-access";
import { saleDetail } from "@/lib/sales/sale-read";
import { BalanceBodySchema } from "@/lib/sales/sale-schemas";

/** POST /api/pos/sales/[id]/balance — take a payment toward a deposit sale (lib/sales/collect-balance.ts). */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales", preset: "lenient" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    await loadAccessibleSale(params.id, actor.viewer.scope);
    const body = await validateBody(request, BalanceBodySchema);
    const result = await collectBalance({
      saleId: params.id,
      tenders: body.tenders,
      requestId: body.requestId,
      registerSessionId: body.registerSessionId,
      registerSessionKey: body.registerSessionKey,
      operator: actor.operator,
      audit: actor.audit,
    });
    return successResponse({ ...(await saleDetail(result.sale)), completed: result.completed, replayed: result.replayed });
  },
);
