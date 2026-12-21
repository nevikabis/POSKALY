import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { LetterTemplateSchema, createLetterTemplate, listLetterTemplates } from "@/lib/hr/letters";

/**
 * HR letter templates (docs/HRM2_PLAN.md §4.12, Q22), while Settings → HR
 * switches letters on.
 *
 * GET  — every template (`?active=1`: only those switched on, for issuing);
 *        the five samples are made, switched off, the first time.
 * POST — a new template; a `{{blank}}` posify does not know is refused.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_letters" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  const activeOnly = new URL(request.url).searchParams.get("active") === "1";
  return successResponse({ templates: await listLetterTemplates(hrActorOf(request, session), { activeOnly }) });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_letters",
    // Demo (P38): the business's own wording every visitor shares, as a settings screen's.
    demo: "block-mutations",
    idempotency: { routeId: "hr.letter-templates.create" },
    rateLimit: { action: "hr:letter-templates:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("letters");
    const input = await validateBody(request, LetterTemplateSchema);
    return createdResponse({ template: await createLetterTemplate(hrActorOf(request, session), input) });
  },
);
