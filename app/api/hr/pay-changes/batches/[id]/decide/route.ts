import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayChangeDecisionSchema } from "@/lib/hr/pay-change-schemas";
import { decidePayChangeBatch } from "@/lib/hr/pay-changes";

/** POST /api/hr/pay-changes/batches/:id/decide — every waiting line of a batch the viewer may decide, approved or refused one by one. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.approve_pay_change",
    rateLimit: { action: "hr:pay-changes:decide", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.batches.decide" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    const body = await validateBody(request, PayChangeDecisionSchema);
    return successResponse(await decidePayChangeBatch(params.id, body, accountingActorOf(request, session)));
  },
);
