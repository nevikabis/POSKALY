import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseFundTransfer } from "@/lib/banking/fund-transfers";

/**
 * POST /api/accounting/transfers/{id}/reverse — a transfer made by mistake,
 * reversed (dated now). Once. Moving money is `accounting.transfers`;
 * undoing it is `accounting.reverse` (Money review gap 1).
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:transfers:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.transfers.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ transfer: await reverseFundTransfer(params.id, body, accountingActorOf(request, session)) });
  },
);
