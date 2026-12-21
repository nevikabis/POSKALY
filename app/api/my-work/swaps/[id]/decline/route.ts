import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapDecisionSchema, declineSwap } from "@/lib/hr/shift-swaps";

/** POST /api/my-work/swaps/:id/decline — the colleague asked says no; both hear (P19). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:swaps:answer", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.swaps.decline" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, SwapDecisionSchema);
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ swap: await declineSwap(self, params.id, input) });
  },
);
