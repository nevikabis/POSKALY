import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { PayRunReturnSchema } from "@/lib/hr/approval-schemas";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { returnPayRun } from "@/lib/hr/pay-runs";

/**
 * POST /api/hr/pay-runs/{id}/return — a run in review back to draft with the reason (docs/HRM2_PLAN.md
 * Q8): sent back by whoever decides its step, or taken back by someone who runs payroll. Allowed with
 * the switch off too, so a run left in review is never stuck.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view_pay",
    rateLimit: { action: "hr:pay-runs:return", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.return", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunReturnSchema);
    return successResponse({ payRun: await returnPayRun(params.id, body, accountingActorOf(request, session)) });
  },
);
