import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { LoanRepaymentSchema } from "@/lib/accounting/owner-loans-schemas";
import { recordLoanRepayment } from "@/lib/accounting/owner-loans";

/** POST /api/accounting/loans/{id}/repayments — principal and interest paid back; never more principal than is left. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:loans:repay", preset: "moderate" },
    idempotency: { routeId: "accounting.loans.repay", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, LoanRepaymentSchema);
    const loan = await recordLoanRepayment(
      params.id,
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ loan });
  },
);
