import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { adjustLeaveBalance } from "@/lib/hr/leave-requests";
import { LeaveAdjustSchema } from "@/lib/hr/leave-schemas";

/** POST /api/hr/leave/adjustments — a balance changed by hand, with the reason (an `adjust` line in the ledger). */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:adjust", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-adjustments.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveAdjustSchema);
    const result = await adjustLeaveBalance(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse(result);
  },
);
