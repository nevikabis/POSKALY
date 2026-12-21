import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { ApplyPayTemplateSchema } from "@/lib/hr/pay-schemas";
import { applyPayTemplate } from "@/lib/hr/pay-templates";

/** POST /api/hr/employees/{id}/pay/template — fills the employee's rate and lines from a pay template, from a day on; nothing links them afterwards. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay:template", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay.template.apply", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ApplyPayTemplateSchema);
    return successResponse({ pay: await applyPayTemplate(params.id, body, accountingActorOf(request, session)) });
  },
);
