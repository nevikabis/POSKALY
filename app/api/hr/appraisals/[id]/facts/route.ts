import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { appraisalFacts } from "@/lib/hr/appraisals";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/appraisals/:id/facts — what posify knows of the round's
 * period beside the scores (docs/HRM2_PLAN.md §4.13): attendance, sales as
 * the salesperson (`sales.view`), the till record (`sales.view`), the praise
 * and warnings on the file. For HR and the reviewer.
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ facts: await appraisalFacts(hrActorOf(request, session), params.id) });
});
