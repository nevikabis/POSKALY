import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { myLetters } from "@/lib/hr/letters";

/**
 * GET /api/my-work/letters — the letters the signed-in person was given,
 * newest first (docs/HRM2_PLAN.md §4.12, Q30). No permission: their own,
 * found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:letters", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("letters");
  return successResponse({ letters: await myLetters(session.user.id) });
});
