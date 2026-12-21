import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { saleDetail } from "@/lib/sales/sale-read";
import { VoidBodySchema } from "@/lib/sales/sale-schemas";
import { voidSale } from "@/lib/sales/void-sale";

/** POST /api/pos/sales/[id]/void — strike a sale out in the register session it was taken in (`pos.void` on the operator). */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:void", preset: "moderate" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, VoidBodySchema);
    const result = await voidSale({
      saleId: params.id,
      reason: body.reason,
      registerSessionId: body.registerSessionId,
      registerSessionKey: body.registerSessionKey,
      operator: actor.operator,
      channel: "pos",
      audit: actor.audit,
      approval: body.approval ?? null,
    });
    return successResponse({ ...(await saleDetail(result.sale)), replayed: result.replayed });
  },
);
