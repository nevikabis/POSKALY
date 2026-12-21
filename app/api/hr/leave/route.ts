import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { leaveSetup } from "@/lib/hr/leave-requests";

/** GET /api/hr/leave — what HR → Leave starts from: the leave types, the branches and the people the viewer sees (docs/HRM_PLAN.md §4.6). */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:setup", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  return successResponse(await leaveSetup(accountingViewerOf(session.user)));
});
