import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { setTaxYearStatus } from "@/lib/hr/tax";
import { TaxYearStatusSchema } from "@/lib/hr/tax-schemas";

/** POST /api/hr/tax-years/{id}/status — a tax year made active (while no other is), or the active one closed. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax-years:status", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.tax-years.status" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxYearStatusSchema);
    return successResponse({ year: await setTaxYearStatus(params.id, body, accountingActorOf(request, session)) });
  },
);
