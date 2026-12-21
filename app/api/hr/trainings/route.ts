import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { TrainingSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { createTraining, listTrainings, trainingFormOptions } from "@/lib/hr/trainings";

/**
 * The trainings (docs/HRM2_PLAN.md §4.14): how long each holds and who must have it.
 *
 * GET  — every training, switched on first, with what the form offers (`hr.view`).
 * POST — a new training (`hr.manage_training`).
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("training");
  const [trainings, options] = await Promise.all([listTrainings(), trainingFormOptions(hrActorOf(request, session))]);
  return successResponse({ trainings, options });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_training",
    // Demo (P38): the business's own list every visitor shares, as a settings screen's.
    demo: "block-mutations",
    idempotency: { routeId: "hr.trainings.create" },
    rateLimit: { action: "hr:trainings:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("training");
    const input = await validateBody(request, TrainingSchema);
    return createdResponse({ training: await createTraining(hrActorOf(request, session), input) });
  },
);
