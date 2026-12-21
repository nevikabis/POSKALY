import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayTemplateSchema } from "@/lib/hr/pay-schemas";
import { createPayTemplate, listPayTemplates } from "@/lib/hr/pay-templates";

/** GET /api/hr/pay-templates — the pay templates (grades): a rate and the usual lines each. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-templates:list", preset: "lenient" } },
  async ({ session }) => {
    await assertHrOn();
    return successResponse({ templates: await listPayTemplates(accountingViewerOf(session.user)) });
  },
);

/** POST /api/hr/pay-templates — a new pay template. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-templates:create", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-templates.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayTemplateSchema);
    return createdResponse({ template: await createPayTemplate(body, accountingActorOf(request, session)) });
  },
);
