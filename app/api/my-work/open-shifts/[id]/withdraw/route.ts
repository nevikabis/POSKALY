import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { withdrawClaim } from "@/lib/hr/open-shifts";

/** POST /api/my-work/open-shifts/:id/withdraw — takes back a request still waiting (docs/HRM2_PLAN.md §4.16). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:open-shifts:answer", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.open_shifts.withdraw" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ openShift: await withdrawClaim(self, params.id) });
  },
);
