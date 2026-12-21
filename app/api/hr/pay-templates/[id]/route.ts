import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayTemplatePatchSchema } from "@/lib/hr/pay-schemas";
import { deletePayTemplate, updatePayTemplate } from "@/lib/hr/pay-templates";

/** PATCH /api/hr/pay-templates/{id} — a pay template changed or switched off; nobody's pay changes with it. */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-templates:update", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-templates.update" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayTemplatePatchSchema);
    return successResponse({ template: await updatePayTemplate(params.id, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/pay-templates/{id} — a pay template removed (no employee is linked to one). */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "hr.run_payroll", rateLimit: { action: "hr:pay-templates:delete", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    await deletePayTemplate(params.id, accountingActorOf(request, session));
    return successResponse({ deleted: true });
  },
);
