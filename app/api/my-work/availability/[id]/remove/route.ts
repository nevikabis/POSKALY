import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { removeMyAvailability } from "@/lib/hr/availability";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/my-work/availability/:id/remove — takes one of their own availability entries off (docs/HRM2_PLAN.md §4.16). */
export const POST = withApi<{ id: string }>(
  { auth: "user", demo: "allow", rateLimit: { action: "my-work:availability:write", preset: "moderate" }, idempotency: { routeId: "my-work.availability.remove" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("availability");
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    await removeMyAvailability(self, params.id);
    return successResponse({ removed: true });
  },
);
