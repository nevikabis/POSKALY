import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { posActorOf } from "@/lib/pos/pos-actor";
import { saleDetail } from "@/lib/sales/sale-read";
import { VoidBodySchema } from "@/lib/sales/sale-schemas";
import { voidSale } from "@/lib/sales/void-sale";

/**
 * POST /api/sales/[id]/void — void an invoice from the back office (`sales.edit`; a sale with
 * returns cannot be voided). Cash a till took goes back out of the open drawer at the sale's
 * branch named by `registerSessionId`; while a drawer holding it is still open the void is
 * refused (lib/sales/void-sale.ts).
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "sales.edit", rateLimit: { action: "sales:void", preset: "moderate" } },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, VoidBodySchema);
    const result = await voidSale({
      saleId: params.id,
      reason: body.reason,
      registerSessionId: body.registerSessionId,
      operator: actor.operator,
      channel: "backoffice",
      audit: actor.audit,
    });
    return successResponse({
      ...(await saleDetail(result.sale, { canViewCost: hasPermission(session.user.permissions, "products.view_cost") })),
      replayed: result.replayed,
    });
  },
);
