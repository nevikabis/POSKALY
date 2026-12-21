import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { PromotionalTemplateBodySchema } from "@/lib/marketing/template-schemas";
import { createPromotionalTemplate, listTemplates } from "@/lib/marketing/templates";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * GET /api/marketing/templates — Marketing → Templates (docs/CRM_PLAN.md
 * §4.4): every automatic message with the owner's words and today's words in
 * each language the business offers, and the offer templates.
 * `marketing.view`.
 */
export const GET = withApi({ auth: "user", permission: "marketing.view" }, async () => {
  return successResponse(await listTemplates(await getSettingsLean()));
});

/** POST /api/marketing/templates — a new offer template (`marketing.manage`). */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:templates", preset: "moderate" },
    idempotency: { routeId: "marketing.templates.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, PromotionalTemplateBodySchema);
    const template = await createPromotionalTemplate(body, {
      userId: session.user.id,
      audit: createAuditContext(request, session),
      settings: await getSettingsLean(),
    });
    return createdResponse({ template });
  },
);
