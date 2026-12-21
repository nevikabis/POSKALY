import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { LetterPreviewSchema, previewLetter } from "@/lib/hr/letters";

/**
 * GET /api/hr/employees/:id/letters/preview?templateId= — the template filled
 * in for them, to read and change before it is issued. A template naming pay
 * needs `hr.view_pay` too.
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.manage_letters" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  const { templateId } = validateQuery(request, LetterPreviewSchema);
  return successResponse({ preview: await previewLetter(hrActorOf(request, session), params.id, templateId) });
});
