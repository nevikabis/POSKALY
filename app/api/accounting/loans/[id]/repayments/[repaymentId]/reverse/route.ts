import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseLoanRepayment } from "@/lib/accounting/owner-loans";

/** POST /api/accounting/loans/{id}/repayments/{repaymentId}/reverse — a repayment recorded by mistake, reversed (dated now). Once. */
export const POST = withApi<{ id: string; repaymentId: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:loans:repayment-reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.loans.repayment-reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ loan: await reverseLoanRepayment(params.id, params.repaymentId, body, accountingActorOf(request, session)) });
  },
);
