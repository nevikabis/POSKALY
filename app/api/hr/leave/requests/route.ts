import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { createLeaveRequest, listLeaveRequests } from "@/lib/hr/leave-requests";
import { LeaveRequestListQuerySchema, LeaveRequestSchema } from "@/lib/hr/leave-schemas";

/** GET /api/hr/leave/requests — leave requests the viewer may see, by status, type, branch, person, days and a name or number. */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:requests", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, LeaveRequestListQuerySchema);
  return successResponse({ requests: await listLeaveRequests(query, accountingViewerOf(session.user)) });
});

/**
 * POST /api/hr/leave/requests — leave entered for someone by a manager (§6.3 W1-C), pending or, with
 * `approve`, approved at once; refused with 409 LEAVE_REFUSED and the problems when it cannot be taken.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:requests:create", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-requests.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveRequestSchema);
    const leave = await createLeaveRequest(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ request: leave });
  },
);
