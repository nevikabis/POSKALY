import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { ShiftTemplateListQuery, ShiftTemplateSchema } from "@/lib/hr/roster-schemas";
import { createShiftTemplate, listShiftTemplates } from "@/lib/hr/shift-templates";

/** GET /api/hr/shift-templates?all=1 — the shift templates (P17, `hr.view`); the archived ones too with `all=1`. */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request }) => {
  await assertHrOn();
  const query = validateQuery(request, ShiftTemplateListQuery);
  return successResponse(await listShiftTemplates({ includeInactive: query.all === "1" }));
});

/** POST /api/hr/shift-templates — a new template (`hr.manage_roster`), audited. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:shift-templates", preset: "moderate" },
    idempotency: { routeId: "hr.shift-templates.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ShiftTemplateSchema);
    const template = await createShiftTemplate(body);
    await audit(createAuditContext(request, session), {
      action: "CREATE",
      resource: "shiftTemplate",
      resourceId: template._id,
      resourceName: template.name,
      changes: { after: { ...template }, summary: `Added the shift template ${template.name}` },
    });
    return createdResponse(template);
  },
);
