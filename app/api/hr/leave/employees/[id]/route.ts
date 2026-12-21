import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { employeeLeave } from "@/lib/hr/leave-requests";

/** GET /api/hr/leave/employees/:id — one person's leave for their file's Leave tab: this year's balances and every request. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:employee", preset: "lenient" } },
  async ({ params, session }) => {
    await assertHrOn();
    return successResponse(await employeeLeave(params.id, accountingViewerOf(session.user)));
  },
);
