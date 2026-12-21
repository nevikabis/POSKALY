import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseOwnerMoney } from "@/lib/accounting/owner-loans";

/** POST /api/accounting/owner-money/{id}/reverse — owner's money recorded by mistake, reversed (dated now). Once. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:owner-money:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.owner-money.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ entry: await reverseOwnerMoney(params.id, body, accountingActorOf(request, session)) });
  },
);
