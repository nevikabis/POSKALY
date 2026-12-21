import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { acceptSwap } from "@/lib/hr/shift-swaps";

/** POST /api/my-work/swaps/:id/accept — the colleague asked says yes; the swap goes to the managers (P19). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:swaps:answer", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.swaps.accept" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ swap: await acceptSwap(self, params.id) });
  },
);
