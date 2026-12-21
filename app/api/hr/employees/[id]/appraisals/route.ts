import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { employeeAppraisals } from "@/lib/hr/appraisals";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/employees/:id/appraisals — an HR file's appraisals
 * (docs/HRM2_PLAN.md §4.13): where each stands for anyone who sees the
 * file; the scores and comments only with `hr.view_private` (or to HR and
 * the reviewer).
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ appraisals: await employeeAppraisals(hrActorOf(request, session), params.id) });
});
