import { ValidationError } from "@/lib/api/errors";
import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { LOCALE_COOKIE_NAME } from "@/lib/i18n/locale-prefix";
import { auditTemplateCreated } from "@/lib/invoice-templates/audit";
import { resolveTemplateLocale } from "@/lib/invoice-templates/locale";
import { createTemplateInputSchema } from "@/lib/invoice-templates/schema";
import { createTemplate, listTemplates } from "@/lib/invoice-templates/service";
import { isTemplateCategory } from "@/lib/invoice-templates/types";

/**
 * The receipt and sale invoice templates (Settings → Invoice templates).
 * `settings.receipt` (D-P04); a demo may look but not save (D-11).
 *
 * GET ?category=receipt|invoice — the list, the default first.
 * POST — a new template: blank, from a preset (in the admin's language when
 * the body names none), or a whole design.
 */
export const GET = withApi({ auth: "user", permission: "settings.receipt", demo: "block-mutations" }, async ({ request }) => {
  const category = request.nextUrl.searchParams.get("category");
  if (category === null) return successResponse(await listTemplates());
  if (!isTemplateCategory(category)) throw new ValidationError({ category: ["Unknown category"] });
  return successResponse(await listTemplates({ category }));
});

export const POST = withApi(
  { auth: "user", permission: "settings.receipt", demo: "block-mutations" },
  async ({ request, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validateBody(request, createTemplateInputSchema);
    const template = await createTemplate(
      input,
      session.user.id,
      resolveTemplateLocale(request.cookies.get(LOCALE_COOKIE_NAME)?.value),
    );
    await auditTemplateCreated(
      createAuditContext(request, session),
      template,
      input.design ? "design" : input.presetKey ? "preset" : "blank",
    );
    return createdResponse(template);
  },
);
