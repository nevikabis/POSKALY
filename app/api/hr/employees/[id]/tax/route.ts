import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { employeeTax } from "@/lib/hr/tax";
import { TaxYearQuerySchema } from "@/lib/hr/tax-schemas";

/** GET /api/hr/employees/{id}/tax — an employee's tax year: declarations, tax kept so far and the year's estimate. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:tax:employee", preset: "lenient" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const query = validateQuery(request, TaxYearQuerySchema);
    return successResponse({ tax: await employeeTax(params.id, query, accountingViewerOf(session.user)) });
  },
);
