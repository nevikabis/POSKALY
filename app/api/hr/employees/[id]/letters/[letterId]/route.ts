import { withApi } from "@/lib/api/handler";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { letterPdfResponse } from "@/lib/hr/letter-response";
import { openEmployeeLetter } from "@/lib/hr/letters";

/**
 * GET /api/hr/employees/:id/letters/:letterId — the letter's PDF, found by the
 * file it is on; 404 `LETTER_NO_PDF` when it was issued without Chromium
 * (print it instead). In the activity log.
 */
export const GET = withApi<{ id: string; letterId: string }>({ auth: "user", permission: "hr.manage_letters" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  return letterPdfResponse(await openEmployeeLetter(hrActorOf(request, session), params.id, params.letterId));
});
