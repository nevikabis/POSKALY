import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { addTaxDeclaration } from "@/lib/hr/tax";
import { TaxDeclarationSchema } from "@/lib/hr/tax-schemas";

/** POST /api/hr/employees/{id}/tax/declarations — an investment, other income or an exemption declared for a tax year. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax:declaration", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.tax.declaration.create", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxDeclarationSchema);
    return createdResponse({ tax: await addTaxDeclaration(params.id, body, accountingActorOf(request, session)) });
  },
);
