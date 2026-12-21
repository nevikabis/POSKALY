import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { advanceFormOptions } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/advances/form-options — the employees, the money accounts (with Cash in transit), today and the last closed day. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:advances:options", preset: "lenient" } },
  async ({ session }) => {
    await assertHrOn();
    return successResponse(await advanceFormOptions(accountingViewerOf(session.user)));
  },
);
