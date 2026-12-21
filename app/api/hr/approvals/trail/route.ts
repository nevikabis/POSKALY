import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { ApprovalTrailQuerySchema } from "@/lib/hr/approval-schemas";
import { approvalTrail } from "@/lib/hr/approvals";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/approvals/trail?kind=&id= — a leave request's or a pay run's approval steps and who
 * decided each (docs/HRM2_PLAN.md §4.3). Read whatever the switch says: a chain kept is shown.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:approvals:trail", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, ApprovalTrailQuerySchema);
  return successResponse({ trail: await approvalTrail(query.kind, query.id, accountingViewerOf(session.user)) });
});
