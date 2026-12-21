import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { payPayRun } from "@/lib/hr/pay-run-payments";
import { PayRunPaySchema } from "@/lib/hr/pay-run-schemas";

/** POST /api/hr/pay-runs/{id}/payments — one person's pay (all or part), or everyone still owed, from cash or a bank. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:pay", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.pay-runs.pay", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunPaySchema);
    const payRun = await payPayRun(params.id, { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ payRun });
  },
);
