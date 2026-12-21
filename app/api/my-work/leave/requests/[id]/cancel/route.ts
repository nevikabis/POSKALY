import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { cancelMyLeave, MyLeaveCancelSchema } from "@/lib/hr/my-work";

/**
 * POST /api/my-work/leave/requests/:id/cancel — the signed-in person cancels a
 * pending leave request of their own (docs/HRM_PLAN.md P32). Someone else's
 * request is a 404; an approved one is refused (409), as their manager cancels it.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:leave:cancel", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.leave-requests.cancel" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, MyLeaveCancelSchema);
    return successResponse({ request: await cancelMyLeave(accountingActorOf(request, session), params.id, body) });
  },
);
