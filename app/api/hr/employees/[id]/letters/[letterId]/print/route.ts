import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { employeeLetterPage } from "@/lib/hr/letters";

/** GET /api/hr/employees/:id/letters/:letterId/print — the letter's page, for the browser's print frame. */
export const GET = withApi<{ id: string; letterId: string }>({ auth: "user", permission: "hr.manage_letters" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  return successResponse({ html: await employeeLetterPage(hrActorOf(request, session), params.id, params.letterId) });
});
