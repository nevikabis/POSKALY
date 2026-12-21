import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { pendingLeavePayouts } from "@/lib/hr/employment";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/employees/:id/end/payouts — leave paid out on leaving that no pay run has taken yet (`hr.view_pay`). */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view_pay" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ payouts: (await pendingLeavePayouts(hrActorOf(request, session), params.id)) ?? [] });
});
