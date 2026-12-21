import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { updateAppraisalForm } from "@/lib/hr/appraisals";
import { AppraisalFormUpdateSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** PATCH /api/hr/appraisals/forms/:id — its name, criteria, scale, or switched on or off; a form a round uses keeps its criteria and scale. */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_appraisals",
    demo: "block-mutations",
    idempotency: { routeId: "hr.appraisals.forms.update" },
    rateLimit: { action: "hr:appraisals:forms:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, AppraisalFormUpdateSchema);
    return successResponse({ form: await updateAppraisalForm(hrActorOf(request, session), params.id, input) });
  },
);
