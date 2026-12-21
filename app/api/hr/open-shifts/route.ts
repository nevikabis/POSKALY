import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { branchOpenShifts, createOpenShift } from "@/lib/hr/open-shifts";
import { OpenShiftCreateSchema, RosterExtraWeekQuery } from "@/lib/hr/roster-extra-schemas";

/**
 * GET /api/hr/open-shifts?locationId=&week= — a branch's open shifts of the
 * week (docs/HRM2_PLAN.md §4.16): posted and filled ones for everyone with
 * `hr.view`; drafts and who asked for each for `hr.manage_roster`.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:open-shifts:read", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("openShifts");
  const query = validateQuery(request, RosterExtraWeekQuery);
  return successResponse(await branchOpenShifts({ ...session.user, audit: createAuditContext(request, session) }, query));
});

/** POST /api/hr/open-shifts — a new open shift (`hr.manage_roster`): a draft, or posted at once with `post`. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:open-shifts:write", preset: "moderate" },
    idempotency: { routeId: "hr.open_shifts.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("openShifts");
    const body = await validateBody(request, OpenShiftCreateSchema);
    return createdResponse({ openShift: await createOpenShift({ ...session.user, audit: createAuditContext(request, session) }, body) });
  },
);
