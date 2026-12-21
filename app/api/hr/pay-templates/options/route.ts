import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { payAccountOptions } from "@/lib/hr/pay-accounts";

/**
 * GET /api/hr/pay-templates/options — the accounts pay lines may name: the
 * expense categories for earnings and contributions, the liabilities for
 * deductions, and the defaults (Settings → HR → Pay reads it too).
 */
export const GET = withApi(
  { auth: "user", permission: ["hr.view_pay", "settings.hr"], rateLimit: { action: "hr:pay:options", preset: "lenient" } },
  async () => {
    await assertHrOn();
    return successResponse({ accounts: await payAccountOptions() });
  },
);
