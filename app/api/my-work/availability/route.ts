import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { addMyAvailability, myAvailability } from "@/lib/hr/availability";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { AvailabilityWindowSchema } from "@/lib/hr/roster-extra-schemas";

/**
 * GET /api/my-work/availability — the signed-in person's own availability
 * still in force (docs/HRM2_PLAN.md §4.16, Q30). No permission: their own,
 * found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:availability", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("availability");
  return successResponse(await myAvailability(session.user.id));
});

/** POST /api/my-work/availability — enters their own: waiting for a manager while approval is needed, else in force at once. */
export const POST = withApi(
  {
    auth: "user",
    rateLimit: { action: "my-work:availability:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.availability.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("availability");
    const body = await validateBody(request, AvailabilityWindowSchema);
    const self = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return createdResponse({ entry: await addMyAvailability(self, body) });
  },
);
