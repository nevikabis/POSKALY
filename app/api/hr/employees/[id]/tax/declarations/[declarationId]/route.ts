import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { deleteTaxDeclaration, updateTaxDeclaration } from "@/lib/hr/tax";
import { TaxDeclarationPatchSchema } from "@/lib/hr/tax-schemas";

/** PATCH /api/hr/employees/{id}/tax/declarations/{declarationId} — a declaration changed (not in a closed tax year). */
export const PATCH = withApi<{ id: string; declarationId: string }>(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    rateLimit: { action: "hr:tax:declaration", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.tax.declaration.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    const body = await validateBody(request, TaxDeclarationPatchSchema);
    return successResponse({ tax: await updateTaxDeclaration(params.id, params.declarationId, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/employees/{id}/tax/declarations/{declarationId} — a declaration removed (not in a closed tax year). */
export const DELETE = withApi<{ id: string; declarationId: string }>(
  { auth: "user", permission: "hr.manage_statutory", rateLimit: { action: "hr:tax:declaration", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("tax");
    return successResponse({ tax: await deleteTaxDeclaration(params.id, params.declarationId, accountingActorOf(request, session)) });
  },
);
