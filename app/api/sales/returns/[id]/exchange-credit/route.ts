import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { createAuditContext } from "@/lib/audit";
import { settleExchangeCredit } from "@/lib/sales/exchange-credit";
import { ExchangeCreditSettleSchema } from "@/lib/sales/exchange-credit-schema";

/**
 * POST /api/sales/returns/:id/exchange-credit — settle what is left of a
 * return's exchange credit (Q1): `store_credit` for the named customer
 * (`customers.manage_credit`), or `cash` out of an open drawer at the
 * return's branch (`pos.return`). Money, so an Idempotency-Key is required.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["customers.manage_credit", "pos.return"],
    rateLimit: { action: "sales:exchange-credit", preset: "moderate" },
    idempotency: { routeId: "sales.exchange-credit", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, ExchangeCreditSettleSchema);
    const credit = await settleExchangeCredit(params.id, input, {
      user: session.user,
      scope: scopeOf(session.user),
      audit: createAuditContext(request, session),
    });
    return successResponse({ credit });
  },
);
