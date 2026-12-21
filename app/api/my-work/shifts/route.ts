import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { MyPeriodQuerySchema, myShifts } from "@/lib/hr/my-work";

/**
 * GET /api/my-work/shifts — the signed-in person's published shifts in a
 * period, this week and next by default (docs/HRM_PLAN.md P32). No
 * permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:shifts", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  return successResponse(await myShifts(session.user.id, validateQuery(request, MyPeriodQuerySchema)));
});
