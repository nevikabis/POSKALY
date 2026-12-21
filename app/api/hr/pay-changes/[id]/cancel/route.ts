import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { cancelPayChange } from "@/lib/hr/pay-changes";

/** POST /api/hr/pay-changes/:id/cancel — a pay change still waiting, withdrawn; its approval steps closed. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.propose_pay_change", "hr.approve_pay_change"],
    permissionMode: "any",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.cancel" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    return successResponse({ change: await cancelPayChange(params.id, accountingActorOf(request, session)) });
  },
);
