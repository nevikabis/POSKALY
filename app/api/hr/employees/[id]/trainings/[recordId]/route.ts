import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { removeTrainingRecord } from "@/lib/hr/trainings";

/** DELETE /api/hr/employees/:id/trainings/:recordId — a record typed in error, its certificate with it. */
export const DELETE = withApi<{ id: string; recordId: string }>(
  {
    auth: "user",
    permission: "hr.manage_training",
    // A record someone added: a demo visitor may take back what they added.
    demo: "allow",
    rateLimit: { action: "hr:employees:trainings:remove", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("training");
    await removeTrainingRecord(hrActorOf(request, session), params.id, params.recordId);
    return successResponse({ removed: true });
  },
);
