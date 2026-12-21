import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { bonusFormOptions } from "@/lib/hr/bonus";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/bonus/form-options — what the bonus run and template forms offer: templates, branches, departments, accounts. */
export const GET = withApi({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:bonus:form-options", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("bonus");
  return successResponse(await bonusFormOptions(accountingViewerOf(session.user)));
});
