import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseOpeningBalance } from "@/lib/banking/opening-balances";

/** POST /api/accounting/opening-balances/{id}/reverse — a wrong opening balance reversed (then entered again). Once. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:openings:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.openings.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ opening: await reverseOpeningBalance(params.id, body, accountingActorOf(request, session)) });
  },
);
