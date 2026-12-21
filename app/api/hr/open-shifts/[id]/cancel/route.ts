import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { cancelOpenShift } from "@/lib/hr/open-shifts";
import { OpenShiftVersionSchema } from "@/lib/hr/roster-extra-schemas";

/** POST /api/hr/open-shifts/:id/cancel — cancels an open shift not yet filled: whoever still waited hears; shifts already given stay (docs/HRM2_PLAN.md §4.16, `hr.manage_roster`). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:open-shifts:write", preset: "moderate" },
    idempotency: { routeId: "hr.open_shifts.cancel" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    const { version } = await validateBody(request, OpenShiftVersionSchema);
    return successResponse({ openShift: await cancelOpenShift({ ...session.user, audit: createAuditContext(request, session) }, params.id, version) });
  },
);
