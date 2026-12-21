import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseLoan } from "@/lib/accounting/owner-loans";

/** POST /api/accounting/loans/{id}/reverse — a loan recorded by mistake, reversed (dated now) once nothing is repaid on it. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:loans:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.loans.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ loan: await reverseLoan(params.id, body, accountingActorOf(request, session)) });
  },
);
