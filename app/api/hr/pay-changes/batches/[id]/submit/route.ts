import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { submitPayChangeBatch } from "@/lib/hr/pay-changes";

/** POST /api/hr/pay-changes/batches/:id/submit — a draft batch sent for approval: every line waits. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.propose_pay_change",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.batches.submit" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    return successResponse({ batch: await submitPayChangeBatch(params.id, accountingActorOf(request, session)) });
  },
);
