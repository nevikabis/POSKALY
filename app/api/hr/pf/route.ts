import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { pfRegister } from "@/lib/hr/statutory";

/**
 * GET /api/hr/pf — HR → Payroll → Provident fund (docs/HRM2_PLAN.md §4.8):
 * everyone the viewer may see with their membership, both shares and, while
 * gratuity is on, what its provision holds. Pay data, so `hr.view_pay`.
 */
export const GET = withApi({ auth: "user", permission: "hr.view_pay" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("pf");
  return successResponse({ register: await pfRegister(hrActorOf(request, session)) });
});
