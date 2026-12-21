import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { myPendingSteps } from "@/lib/hr/approvals";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/approvals — the approval steps the viewer may decide now (docs/HRM2_PLAN.md Q29), oldest
 * first: HR → Approvals. `hr.view` opens it, since a team's manager on the file decides there (Q5).
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:approvals", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("approvals");
  return successResponse({ items: await myPendingSteps(accountingViewerOf(session.user)) });
});
