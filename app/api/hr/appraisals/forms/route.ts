import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAppraisalForm, listAppraisalForms } from "@/lib/hr/appraisals";
import { AppraisalFormSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * Appraisal forms (docs/HRM2_PLAN.md §4.13): criteria with weights adding
 * up to 100.
 *
 * GET  — every form, switched on first.
 * POST — a new form.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_appraisals" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ forms: await listAppraisalForms(hrActorOf(request, session)) });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_appraisals",
    // Demo (P38): the business's own form every visitor shares, as a settings screen's.
    demo: "block-mutations",
    idempotency: { routeId: "hr.appraisals.forms.create" },
    rateLimit: { action: "hr:appraisals:forms:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, AppraisalFormSchema);
    return createdResponse({ form: await createAppraisalForm(hrActorOf(request, session), input) });
  },
);
