import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseTaxSettlement } from "@/lib/accounting/tax-settlements";

/** POST /api/accounting/tax-settlements/{id}/reverse — G15: a settlement recorded by mistake, reversed (dated now). Once. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:tax-settlements:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.tax-settlements.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ settlement: await reverseTaxSettlement(params.id, body, accountingActorOf(request, session)) });
  },
);
