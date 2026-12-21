import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { removeAvailability } from "@/lib/hr/availability";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/hr/availability/:id/remove — a manager takes an availability entry off (docs/HRM2_PLAN.md §4.16). */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "hr.manage_roster", demo: "allow", rateLimit: { action: "hr:availability:write", preset: "moderate" }, idempotency: { routeId: "hr.availability.remove" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("availability");
    await removeAvailability({ ...session.user, audit: createAuditContext(request, session) }, params.id);
    return successResponse({ removed: true });
  },
);
