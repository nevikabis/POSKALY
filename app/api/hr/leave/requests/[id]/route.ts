import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { getLeaveRequest } from "@/lib/hr/leave-requests";

/** GET /api/hr/leave/requests/:id — one request, its shifts in the leave (P21) and, while pending, what stands in its way. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:request", preset: "lenient" } },
  async ({ params, session }) => {
    await assertHrOn();
    return successResponse(await getLeaveRequest(params.id, accountingViewerOf(session.user)));
  },
);
