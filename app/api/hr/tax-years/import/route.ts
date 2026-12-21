import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { importTaxYear } from "@/lib/hr/tax";
import { TaxYearImportSchema } from "@/lib/hr/tax-schemas";

/** POST /api/hr/tax-years/import — a tax year read from its file, always as a draft (E1). */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax-years:import", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.tax-years.import", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxYearImportSchema);
    return createdResponse({ year: await importTaxYear(body.file, accountingActorOf(request, session)) });
  },
);
