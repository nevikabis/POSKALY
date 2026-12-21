import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { claimOpenShift } from "@/lib/hr/open-shifts";

/** POST /api/my-work/open-shifts/:id/claim — asks for an open shift they may take; with who-gets-it on first, it is theirs at once (docs/HRM2_PLAN.md §4.16). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:open-shifts:answer", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.open_shifts.claim" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ openShift: await claimOpenShift(self, params.id) });
  },
);
