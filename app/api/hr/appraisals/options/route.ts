import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { appraisalFormOptions } from "@/lib/hr/appraisals";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/appraisals/options — the forms switched on, and the departments, roles and job titles a round may be for. */
export const GET = withApi({ auth: "user", permission: "hr.manage_appraisals" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse(await appraisalFormOptions(hrActorOf(request, session)));
});
