import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { cancelSwap } from "@/lib/hr/shift-swaps";

/** POST /api/my-work/swaps/:id/cancel — the one who asked takes the swap back, while nobody has approved it. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:swaps:answer", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.swaps.cancel" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ swap: await cancelSwap(self, params.id) });
  },
);
