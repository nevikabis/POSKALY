import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { employeePayChanges } from "@/lib/hr/pay-changes";

/** GET /api/hr/employees/:id/pay-changes — the Pay tab's card: someone's pay changes and what the viewer may do (HRM2 §4.11). */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-changes", preset: "lenient" } }, async ({ params, session }) => {
  await assertHrOn();
  await assertHrFeature("payChanges");
  return successResponse(await employeePayChanges(params.id, accountingViewerOf(session.user)));
});
