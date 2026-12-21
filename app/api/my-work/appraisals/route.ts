import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { myAppraisals } from "@/lib/hr/appraisals";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/my-work/appraisals — the signed-in person's own appraisals
 * (docs/HRM2_PLAN.md §4.13, Q30): their own review, and the result once it
 * is shared with them. No permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:appraisals", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("appraisal");
  return successResponse({ appraisals: await myAppraisals(session.user.id) });
});
