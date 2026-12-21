import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { leaveBalances } from "@/lib/hr/leave-requests";
import { LeaveBalanceQuerySchema } from "@/lib/hr/leave-schemas";

/**
 * GET /api/hr/leave/balances — each person's balances in their leave year, per type. The year's grants
 * and accruals are posted first, so the figures are right whether or not the daily job ran.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:balances", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, LeaveBalanceQuerySchema);
  return successResponse({ balances: await leaveBalances(query, accountingViewerOf(session.user)) });
});
