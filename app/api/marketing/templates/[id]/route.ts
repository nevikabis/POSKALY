import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { PromotionalTemplatePatchSchema } from "@/lib/marketing/template-schemas";
import { deletePromotionalTemplate, updatePromotionalTemplate } from "@/lib/marketing/templates";
import { getSettingsLean } from "@/lib/settings/settings-store";

type Params = { id: string };

/** PATCH /api/marketing/templates/:id — an offer template's name, words, or archived state (`marketing.manage`). */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:templates", preset: "moderate" },
    idempotency: { routeId: "marketing.templates.update", required: true },
  },
  async ({ request, session, params }) => {
    const body = await validateBody(request, PromotionalTemplatePatchSchema);
    const template = await updatePromotionalTemplate(params.id, body, {
      audit: createAuditContext(request, session),
      settings: await getSettingsLean(),
    });
    return successResponse({ template });
  },
);

/** DELETE /api/marketing/templates/:id — an offer template no unfinished campaign uses (`marketing.manage`). */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "marketing.manage", rateLimit: { action: "marketing:templates", preset: "moderate" } },
  async ({ request, session, params }) => {
    await deletePromotionalTemplate(params.id, { audit: createAuditContext(request, session) });
    return successResponse({ deleted: true });
  },
);
