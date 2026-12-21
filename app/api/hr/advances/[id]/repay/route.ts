import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { repayAdvance } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { AdvanceRepaySchema } from "@/lib/hr/pay-schemas";

/** POST /api/hr/advances/{id}/repay — the employee paid part or all of it back in cash or to a bank; never more than is left. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:advances:repay", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.advances.repay", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, AdvanceRepaySchema);
    const advance = await repayAdvance(params.id, { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ advance });
  },
);
