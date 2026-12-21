import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapRequestSchema, mySwaps, requestSwap } from "@/lib/hr/shift-swaps";

/**
 * GET /api/my-work/swaps — the signed-in person's shift swaps, asked and
 * asked of them, and their shifts still to come that they may offer
 * (docs/HRM_PLAN.md P19, P32). No permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:swaps", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  return successResponse(await mySwaps(session.user.id));
});

/** POST /api/my-work/swaps — asks a colleague to take one of their shifts, or to trade it for one of theirs. */
export const POST = withApi(
  {
    auth: "user",
    rateLimit: { action: "my-work:swaps:request", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.swaps.request" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const input = await validateBody(request, SwapRequestSchema);
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return createdResponse({ swap: await requestSwap(self, input) });
  },
);
