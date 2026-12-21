import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { createTaxYear, listTaxYears } from "@/lib/hr/tax";
import { TaxYearSchema } from "@/lib/hr/tax-schemas";

/** GET /api/hr/tax-years — the tax years with their slabs and rules (docs/HRM2_PLAN.md §4.7). */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:tax-years:list", preset: "lenient" } },
  async ({ session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    return successResponse(await listTaxYears(accountingViewerOf(session.user)));
  },
);

/** POST /api/hr/tax-years — a new tax year, as a draft. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax-years:create", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.tax-years.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxYearSchema);
    return createdResponse({ year: await createTaxYear(body, accountingActorOf(request, session)) });
  },
);
