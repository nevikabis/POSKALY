import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { approveLeaveRequest } from "@/lib/hr/leave-requests";
import { LeaveDecisionSchema } from "@/lib/hr/leave-schemas";

/** POST /api/hr/leave/requests/:id/approve — approves a pending request: checked again, its days taken, the shifts chosen cancelled (P21). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:requests:approve", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-requests.approve" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveDecisionSchema);
    return successResponse({ request: await approveLeaveRequest(params.id, body, accountingActorOf(request, session)) });
  },
);
