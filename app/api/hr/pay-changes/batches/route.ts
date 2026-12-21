import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayChangeBatchSchema } from "@/lib/hr/pay-change-schemas";
import { createPayChangeBatch, listPayChangeBatches } from "@/lib/hr/pay-changes";

/** GET /api/hr/pay-changes/batches — the raises for many, newest first (HRM2 §4.11). */
export const GET = withApi({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-changes", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("payChanges");
  return successResponse({ batches: await listPayChangeBatches(accountingViewerOf(session.user)) });
});

/** POST /api/hr/pay-changes/batches — a draft raise for many: a percent or an amount from a day on; who was left out, and why. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.propose_pay_change",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.batches.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    const body = await validateBody(request, PayChangeBatchSchema);
    return createdResponse(await createPayChangeBatch(body, accountingActorOf(request, session)));
  },
);
