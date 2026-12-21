import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { listBonusTemplates, saveBonusTemplate } from "@/lib/hr/bonus";
import { BonusTemplateSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/bonus/templates — the festival bonus templates (HRM2 §4.5), active ones first. */
export const GET = withApi({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:bonus:templates", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("bonus");
  return successResponse(await listBonusTemplates(accountingViewerOf(session.user)));
});

/** POST /api/hr/bonus/templates — a new bonus template: how much, and who qualifies. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:bonus:templates:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.bonus.templates.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, BonusTemplateSchema);
    return createdResponse({ template: await saveBonusTemplate(null, body, accountingActorOf(request, session)) });
  },
);
