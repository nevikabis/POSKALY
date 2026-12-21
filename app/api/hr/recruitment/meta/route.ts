import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { candidatesByStage, recruitmentMeta } from "@/lib/hr/recruitment";

/**
 * What HR → Recruitment needs besides its lists (docs/HRM2_PLAN.md §4.15):
 * Settings → HR's stages, the erase setting, the appraisal forms an interview
 * may be scored on, and how many candidates each stage holds.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_recruitment" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("recruitment");
  const meta = await recruitmentMeta(hrActorOf(request, session));
  return successResponse({ ...meta, byStage: await candidatesByStage() });
});
