import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { isAutomaticTemplateEvent } from "@/lib/marketing/template-catalog";
import { AutomaticTemplateBodySchema } from "@/lib/marketing/template-schemas";
import { saveAutomaticTemplate } from "@/lib/marketing/templates";
import { getSettingsLean } from "@/lib/settings/settings-store";

type Params = { event: string };

/**
 * PUT /api/marketing/templates/automatic/:event — the owner's words for a
 * message posify sends (a receipt, a reminder), in every language at once: a
 * language left out goes back to today's words ("Default text"), and nothing
 * left removes the template. `marketing.manage`.
 */
export const PUT = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:templates", preset: "moderate" },
    idempotency: { routeId: "marketing.templates.automatic", required: true },
    // What every visitor of a demo reads: kept as the demo shop has it.
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    if (!isAutomaticTemplateEvent(params.event)) throw new NotFoundError("Template");
    const body = await validateBody(request, AutomaticTemplateBodySchema);
    const template = await saveAutomaticTemplate(params.event, body, {
      userId: session.user.id,
      audit: createAuditContext(request, session),
      settings: await getSettingsLean(),
    });
    return successResponse({ template });
  },
);
