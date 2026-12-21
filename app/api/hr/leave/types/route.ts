import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { LeaveTypeSchema } from "@/lib/hr/leave-schemas";
import { createLeaveType, listLeaveTypes } from "@/lib/hr/leave-types";

/** GET /api/hr/leave/types[?all=1] — the leave types (all: the switched-off ones too). */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:types", preset: "lenient" } }, async ({ request }) => {
  await assertHrOn();
  return successResponse({ types: await listLeaveTypes({ includeInactive: new URL(request.url).searchParams.get("all") === "1" }) });
});

/** POST /api/hr/leave/types — a new kind of leave (P20); the whole business's setup, so only someone at every branch. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_leave",
    rateLimit: { action: "hr:leave:types:create", preset: "moderate" },
    // P38: leave is the demo's to try.
    demo: "allow",
    idempotency: { routeId: "hr.leave-types.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LeaveTypeSchema);
    return createdResponse({ type: await createLeaveType(body, accountingActorOf(request, session)) });
  },
);
