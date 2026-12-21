import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { approvalSetup } from "@/lib/hr/approvals";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/approvals/setup — what Settings → HR → Approvals needs: the leave types to pick from, and
 * whether anyone but the Owner may approve a pay run (Q9's warning as the switch goes on).
 */
export const GET = withApi({ auth: "user", permission: "settings.hr", rateLimit: { action: "hr:approvals:setup", preset: "lenient" } }, async () => {
  await assertHrOn();
  return successResponse(await approvalSetup());
});
