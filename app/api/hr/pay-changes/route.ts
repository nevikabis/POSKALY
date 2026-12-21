import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { PayChangeListQuerySchema, PayChangeProposeSchema } from "@/lib/hr/pay-change-schemas";
import { listPayChanges, payChangesToday, proposePayChange } from "@/lib/hr/pay-changes";

/** GET /api/hr/pay-changes?status=&employeeId=&batchId= — pay changes of the viewer's branches, newest first (HRM2 §4.11). */
export const GET = withApi({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-changes", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("payChanges");
  const query = validateQuery(request, PayChangeListQuerySchema);
  return successResponse({ changes: await listPayChanges(accountingViewerOf(session.user), query), today: await payChangesToday() });
});

/** POST /api/hr/pay-changes — one person's new rate (or a percent) from a day on, proposed for approval. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.propose_pay_change",
    rateLimit: { action: "hr:pay-changes:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-changes.propose", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("payChanges");
    const body = await validateBody(request, PayChangeProposeSchema);
    return createdResponse({ change: await proposePayChange(body, accountingActorOf(request, session)) });
  },
);
