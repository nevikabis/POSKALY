import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { LeaveTypeUpdateSchema } from "@/lib/hr/leave-schemas";
import { updateLeaveType } from "@/lib/hr/leave-types";

/** PATCH /api/hr/leave/types/:id — a leave type changed, or switched off or on (never deleted: its ledger names it). */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:types:update", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.leave-types.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveTypeUpdateSchema);
    return successResponse({ type: await updateLeaveType(params.id, body, accountingActorOf(request, session)) });
  },
);
