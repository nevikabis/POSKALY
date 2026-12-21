import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { assignClaim } from "@/lib/hr/open-shifts";

/** POST /api/hr/open-shift-claims/:id/assign — gives a place of the open shift to someone who asked: the roster makes their published shift (docs/HRM2_PLAN.md §4.16, `hr.manage_roster`). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:open-shifts:write", preset: "moderate" },
    idempotency: { routeId: "hr.open_shift_claims.assign" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    return successResponse({ openShift: await assignClaim({ ...session.user, audit: createAuditContext(request, session) }, params.id) });
  },
);
