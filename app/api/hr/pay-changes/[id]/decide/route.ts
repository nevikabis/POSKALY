import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayChangeDecisionSchema } from "@/lib/hr/pay-change-schemas";
import { decidePayChange } from "@/lib/hr/pay-changes";

/**
 * POST /api/hr/pay-changes/:id/decide — approve or refuse a waiting pay change (HRM2 §4.11, Q21):
 * through its approval step while approvals of pay changes are on, else in one step. Approved, the
 * rate is written and any back pay of approved pay runs becomes a one-off for the next run.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.approve_pay_change",
    rateLimit: { action: "hr:pay-changes:decide", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.decide" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    const body = await validateBody(request, PayChangeDecisionSchema);
    return successResponse({ change: await decidePayChange(params.id, body, accountingActorOf(request, session)) });
  },
);
