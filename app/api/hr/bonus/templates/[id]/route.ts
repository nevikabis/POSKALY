import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { saveBonusTemplate } from "@/lib/hr/bonus";
import { BonusTemplateSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** PATCH /api/hr/bonus/templates/:id — the whole template again, changed; `isActive: false` puts it away (a bonus run made from it stays). */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:bonus:templates:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.bonus.templates.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, BonusTemplateSchema);
    return successResponse({ template: await saveBonusTemplate(params.id, body, accountingActorOf(request, session)) });
  },
);
