import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { payRunFormOptions } from "@/lib/hr/pay-runs";

/** GET /api/hr/pay-runs/form-options — each frequency's current period, the branches, the money accounts, today and the last closed day. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-runs:options", preset: "lenient" } },
  async ({ session }) => {
    await assertHrOn();
    return successResponse(await payRunFormOptions(accountingViewerOf(session.user)));
  },
);
