import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { taxWithheld } from "@/lib/hr/tax";
import { TaxYearQuerySchema } from "@/lib/hr/tax-schemas";

/** GET /api/hr/tax-years/withheld — the income tax a year's approved pay runs kept back, by person and month. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:tax-years:withheld", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const query = validateQuery(request, TaxYearQuerySchema);
    return successResponse({ report: await taxWithheld(query, accountingViewerOf(session.user)) });
  },
);
