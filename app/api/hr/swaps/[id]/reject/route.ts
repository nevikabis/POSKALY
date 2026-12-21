import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapDecisionSchema, rejectSwap } from "@/lib/hr/shift-swaps";

/** POST /api/hr/swaps/:id/reject — refuses a swap still open; both people hear (P19). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    idempotency: { routeId: "hr.swaps.reject" },
    rateLimit: { action: "hr:swaps:decide", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, SwapDecisionSchema);
    return successResponse({ swap: await rejectSwap({ ...session.user, audit: createAuditContext(request, session) }, params.id, input) });
  },
);
