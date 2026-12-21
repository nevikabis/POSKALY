import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { myPayslips } from "@/lib/hr/my-payslips";

/**
 * GET /api/my-work/payslips — the signed-in person's payslips, one per
 * approved pay run they were on, newest first (docs/HRM_PLAN.md P29, P32).
 * No permission: their own, found by the session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:payslips", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  return successResponse(await myPayslips(session.user.id));
});
