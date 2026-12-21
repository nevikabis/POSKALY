import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { listAppraisals } from "@/lib/hr/appraisals";
import { AppraisalListQuerySchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/appraisals — appraisals (docs/HRM2_PLAN.md §4.13):
 * `?mine=reviewer` the ones the caller reviews (their own people's, the
 * reviewer needing nothing but `hr.view`); otherwise every one in the
 * caller's branches, `?cycleId=` one round's (`hr.manage_appraisals`).
 * Scores and comments only for whoever may read them.
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  const query = validateQuery(request, AppraisalListQuerySchema);
  return successResponse({ appraisals: await listAppraisals(hrActorOf(request, session), query) });
});
