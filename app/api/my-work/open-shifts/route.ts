import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { myOpenShifts } from "@/lib/hr/open-shifts";

/**
 * GET /api/my-work/open-shifts — the open shifts posted at the signed-in
 * person's branches still to come, whether they may take each, and those they
 * asked for lately (docs/HRM2_PLAN.md §4.16, Q30). No permission: their own,
 * found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:open-shifts", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("openShifts");
  return successResponse(await myOpenShifts(session.user.id));
});
