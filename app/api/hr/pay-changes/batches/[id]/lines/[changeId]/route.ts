import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayChangeBatchLineSchema } from "@/lib/hr/pay-change-schemas";
import { updatePayChangeBatchLine } from "@/lib/hr/pay-changes";

/** PATCH /api/hr/pay-changes/batches/:id/lines/:changeId — a draft batch's line: its new rate typed in, or `remove`. */
export const PATCH = withApi<{ id: string; changeId: string }>(
  {
    auth: "user",
    permission: "hr.propose_pay_change",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.batches.line" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    const body = await validateBody(request, PayChangeBatchLineSchema);
    return successResponse({ batch: await updatePayChangeBatchLine(params.id, params.changeId, body, accountingActorOf(request, session)) });
  },
);
