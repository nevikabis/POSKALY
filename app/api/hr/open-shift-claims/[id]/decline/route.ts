import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { declineClaim } from "@/lib/hr/open-shifts";

/** POST /api/hr/open-shift-claims/:id/decline — turns down someone who asked for an open shift; they hear (docs/HRM2_PLAN.md §4.16, `hr.manage_roster`). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:open-shifts:write", preset: "moderate" },
    idempotency: { routeId: "hr.open_shift_claims.decline" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    return successResponse({ openShift: await declineClaim({ ...session.user, audit: createAuditContext(request, session) }, params.id) });
  },
);
