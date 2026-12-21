import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { rejectLeaveRequest } from "@/lib/hr/leave-requests";
import { LeaveDecisionSchema } from "@/lib/hr/leave-schemas";

/** POST /api/hr/leave/requests/:id/reject — refuses a pending request, with a note; nothing is taken. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:requests:reject", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-requests.reject" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveDecisionSchema);
    return successResponse({ request: await rejectLeaveRequest(params.id, body, accountingActorOf(request, session)) });
  },
);
