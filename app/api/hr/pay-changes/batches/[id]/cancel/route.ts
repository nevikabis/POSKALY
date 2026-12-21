import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { cancelPayChangeBatch } from "@/lib/hr/pay-changes";

/** POST /api/hr/pay-changes/batches/:id/cancel — a draft batch thrown away, or the lines still waiting withdrawn. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.propose_pay_change",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.batches.cancel" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    return successResponse({ batch: await cancelPayChangeBatch(params.id, accountingActorOf(request, session)) });
  },
);
