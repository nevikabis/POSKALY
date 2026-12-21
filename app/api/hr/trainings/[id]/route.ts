import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { TrainingUpdateSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { updateTraining } from "@/lib/hr/trainings";

/** PATCH /api/hr/trainings/:id — its name, months, who must have it, or switched on or off (never deleted: records keep it). */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_training",
    demo: "block-mutations",
    idempotency: { routeId: "hr.trainings.update" },
    rateLimit: { action: "hr:trainings:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("training");
    const input = await validateBody(request, TrainingUpdateSchema);
    return successResponse({ training: await updateTraining(hrActorOf(request, session), params.id, input) });
  },
);
