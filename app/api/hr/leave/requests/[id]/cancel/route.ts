import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { cancelLeaveRequest } from "@/lib/hr/leave-requests";
import { LeaveDecisionSchema } from "@/lib/hr/leave-schemas";

/** POST /api/hr/leave/requests/:id/cancel — cancels a pending or approved request; an approved one gives its days back unless an approved pay run covers them. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:requests:cancel", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-requests.cancel" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveDecisionSchema);
    return successResponse({ request: await cancelLeaveRequest(params.id, body, accountingActorOf(request, session)) });
  },
);
