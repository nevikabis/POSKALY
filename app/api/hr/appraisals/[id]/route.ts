import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { decideAppraisal, getAppraisal } from "@/lib/hr/appraisals";
import { AppraisalStepSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/**
 * One appraisal (docs/HRM2_PLAN.md §4.13).
 *
 * GET  — as the caller may read it: HR and the file's viewers in their
 *        branches, its reviewer wherever the person works.
 * POST — a step: skip their own review, save or send the reviewer's
 *        scores, share or send back (HR), change the reviewer (HR). Nobody
 *        takes a step on their own appraisal here (My work has theirs).
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ appraisal: await getAppraisal(hrActorOf(request, session), params.id) });
});

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.view",
    demo: "allow",
    idempotency: { routeId: "hr.appraisals.step" },
    rateLimit: { action: "hr:appraisals:step", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, AppraisalStepSchema);
    return successResponse({ appraisal: await decideAppraisal(hrActorOf(request, session), params.id, input) });
  },
);
