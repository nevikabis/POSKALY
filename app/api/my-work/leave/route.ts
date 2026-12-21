import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { myLeave } from "@/lib/hr/my-work";

/**
 * GET /api/my-work/leave — the signed-in person's leave balances, their
 * requests and the leave types they may ask for (docs/HRM_PLAN.md P32). No
 * permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:leave", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  return successResponse(await myLeave(accountingViewerOf(session.user)));
});
