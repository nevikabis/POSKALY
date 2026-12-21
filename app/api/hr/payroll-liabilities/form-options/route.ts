import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { liabilityFormOptions } from "@/lib/hr/payroll-liabilities";

/** GET /api/hr/payroll-liabilities/form-options — the money accounts, the liabilities deductions are held in, today and the last closed day. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:payroll-liabilities:options", preset: "lenient" } },
  async ({ session }) => {
    await assertHrOn();
    return successResponse(await liabilityFormOptions(accountingViewerOf(session.user)));
  },
);
