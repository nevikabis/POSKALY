import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAppraisalCycle, listAppraisalCycles } from "@/lib/hr/appraisals";
import { AppraisalCycleSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * Appraisal rounds (docs/HRM2_PLAN.md §4.13).
 *
 * GET  — every round, newest period first, with how many appraisals are at each step.
 * POST — a new round, as a draft.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_appraisals" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ cycles: await listAppraisalCycles(hrActorOf(request, session)) });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_appraisals",
    demo: "allow",
    idempotency: { routeId: "hr.appraisals.cycles.create" },
    rateLimit: { action: "hr:appraisals:cycles:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, AppraisalCycleSchema);
    return createdResponse({ cycle: await createAppraisalCycle(hrActorOf(request, session), input) });
  },
);
