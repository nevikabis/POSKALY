import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunVersionSchema } from "@/lib/hr/pay-run-schemas";
import { recalculatePayRun } from "@/lib/hr/pay-runs";

/** POST /api/hr/pay-runs/{id}/recalculate — a draft worked out again from today's pay, hours, leave and advances; typed lines stay. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:recalculate", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.recalculate" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunVersionSchema);
    return successResponse({ payRun: await recalculatePayRun(params.id, body, accountingActorOf(request, session)) });
  },
);
