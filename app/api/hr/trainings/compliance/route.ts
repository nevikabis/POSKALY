import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { trainingCompliance } from "@/lib/hr/trainings";

/**
 * GET /api/hr/trainings/compliance — everyone still employed in the
 * caller's branches who misses a training they must have, or whose record
 * has run out or soon will (docs/HRM2_PLAN.md §4.14).
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("training");
  return successResponse({ compliance: await trainingCompliance(hrActorOf(request, session)) });
});
