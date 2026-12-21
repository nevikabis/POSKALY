import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { decideAvailability } from "@/lib/hr/availability";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { AvailabilityDecisionSchema } from "@/lib/hr/roster-extra-schemas";

/** POST /api/hr/availability/:id/decide — approves or refuses availability that waits; never one's own; its person hears. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:availability:write", preset: "moderate" },
    idempotency: { routeId: "hr.availability.decide" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("availability");
    const { decision } = await validateBody(request, AvailabilityDecisionSchema);
    return successResponse({ entry: await decideAvailability({ ...session.user, audit: createAuditContext(request, session) }, params.id, decision) });
  },
);
