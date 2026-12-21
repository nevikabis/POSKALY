import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { LetterTemplateUpdateSchema, updateLetterTemplate } from "@/lib/hr/letters";

/** PATCH /api/hr/letter-templates/:id — its name, kind, wording, or switched on or off (never deleted: a letter keeps its template). */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_letters",
    demo: "block-mutations",
    rateLimit: { action: "hr:letter-templates:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("letters");
    const input = await validateBody(request, LetterTemplateUpdateSchema);
    return successResponse({ template: await updateLetterTemplate(hrActorOf(request, session), params.id, input) });
  },
);
