import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { cancelLeavePayout } from "@/lib/hr/employment";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * DELETE /api/hr/employees/:id/end/payouts/:oneOffId — takes back a leave
 * payout no pay run has taken yet: the line is cancelled and the days go back
 * into the balance (`hr.run_payroll`).
 */
export const DELETE = withApi<{ id: string; oneOffId: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    demo: "allow",
    rateLimit: { action: "hr:employees:payout-cancel", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await cancelLeavePayout(hrActorOf(request, session), params.id, params.oneOffId);
    return successResponse({ cancelled: true });
  },
);
