import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { deleteTaxYear, updateTaxYear } from "@/lib/hr/tax";
import { TaxYearPatchSchema } from "@/lib/hr/tax-schemas";

/** PATCH /api/hr/tax-years/{id} — a draft or the active tax year changed (a closed one changes no more). */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax-years:update", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.tax-years.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxYearPatchSchema);
    return successResponse({ year: await updateTaxYear(params.id, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/tax-years/{id} — a draft tax year nobody declared against, removed. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "hr.manage_statutory", rateLimit: { action: "hr:tax-years:delete", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    await deleteTaxYear(params.id, accountingActorOf(request, session));
    return successResponse({ deleted: true });
  },
);
