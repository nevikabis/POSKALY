import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { MyPeriodQuerySchema, myHours } from "@/lib/hr/my-work";

/**
 * GET /api/my-work/hours — the signed-in person's time entries in a period,
 * this pay period by default, and their offline clock-ins still to confirm
 * (docs/HRM_PLAN.md P32). No permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:hours", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  return successResponse(await myHours(session.user.id, validateQuery(request, MyPeriodQuerySchema)));
});
