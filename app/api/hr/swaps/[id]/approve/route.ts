import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapDecisionSchema, approveSwap } from "@/lib/hr/shift-swaps";

/**
 * POST /api/hr/swaps/:id/approve — approves a swap the colleague accepted:
 * the shifts change hands in one go and both people hear (P19). Refused when
 * a shift changed since, has started, or would overlap another.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    idempotency: { routeId: "hr.swaps.approve" },
    rateLimit: { action: "hr:swaps:decide", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, SwapDecisionSchema);
    return successResponse({ swap: await approveSwap({ ...session.user, audit: createAuditContext(request, session) }, params.id, input) });
  },
);
