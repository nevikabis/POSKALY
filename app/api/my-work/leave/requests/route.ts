import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { MyLeaveRequestSchema, requestMyLeave } from "@/lib/hr/my-work";

/**
 * POST /api/my-work/leave/requests — the signed-in person asks for leave
 * (docs/HRM_PLAN.md §4.6, P32): always pending, for themselves only; the
 * branch's `hr.manage_leave` hear of it. Refused with 409 LEAVE_REFUSED and
 * the problems when it cannot be taken.
 */
export const POST = withApi(
  {
    auth: "user",
    rateLimit: { action: "my-work:leave:request", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.leave-requests.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, MyLeaveRequestSchema);
    const leave = await requestMyLeave(accountingActorOf(request, session), {
      ...body,
      requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")),
    });
    return createdResponse({ request: leave });
  },
);
