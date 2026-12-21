import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunVersionSchema } from "@/lib/hr/pay-run-schemas";
import { submitPayRun } from "@/lib/hr/pay-runs";

/** POST /api/hr/pay-runs/{id}/submit — a draft sent for review (docs/HRM2_PLAN.md Q8): locked, and someone else approves it. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:submit", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.submit", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("approvals");
    const body = await validateBody(request, PayRunVersionSchema);
    return successResponse({ payRun: await submitPayRun(params.id, body, accountingActorOf(request, session)) });
  },
);
