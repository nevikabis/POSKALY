import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { addAvailabilityFor, branchAvailability } from "@/lib/hr/availability";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { AvailabilityForSchema, RosterExtraWeekQuery } from "@/lib/hr/roster-extra-schemas";

/**
 * GET /api/hr/availability?locationId=&week= — a branch's availability in
 * force that week (docs/HRM2_PLAN.md §4.16); for `hr.manage_roster` also what
 * waits for a decision and whom it may be entered for.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:availability:read", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("availability");
  const query = validateQuery(request, RosterExtraWeekQuery);
  return successResponse(await branchAvailability({ ...session.user, audit: createAuditContext(request, session) }, query));
});

/** POST /api/hr/availability — a manager enters it for someone (usually without a login), in force at once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:availability:write", preset: "moderate" },
    idempotency: { routeId: "hr.availability.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("availability");
    const { employeeId, ...body } = await validateBody(request, AvailabilityForSchema);
    return createdResponse({ entry: await addAvailabilityFor({ ...session.user, audit: createAuditContext(request, session) }, employeeId, body) });
  },
);
