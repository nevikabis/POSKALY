import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { ShiftTemplateUpdateSchema } from "@/lib/hr/roster-schemas";
import { deleteShiftTemplate, updateShiftTemplate } from "@/lib/hr/shift-templates";

type Params = { id: string };

/** PATCH /api/hr/shift-templates/:id — changes or archives a template (`hr.manage_roster`); shifts made from it keep their times. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:shift-templates", preset: "moderate" },
    idempotency: { routeId: "hr.shift-templates.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const body = await validateBody(request, ShiftTemplateUpdateSchema);
    const { before, after } = await updateShiftTemplate(params.id, body);
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "shiftTemplate",
      resourceId: after._id,
      resourceName: after.name,
      changes: { before: { ...before }, after: { ...after }, summary: `Changed the shift template ${after.name}` },
    });
    return successResponse(after);
  },
);

/** DELETE /api/hr/shift-templates/:id — removes a template (`hr.manage_roster`); its shifts stay, unlinked. Allowed on a demo (P38). */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_roster", demo: "allow", rateLimit: { action: "hr:shift-templates", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    const template = await deleteShiftTemplate(params.id);
    await audit(createAuditContext(request, session), {
      action: "DELETE",
      resource: "shiftTemplate",
      resourceId: template._id,
      resourceName: template.name,
      changes: { before: { ...template }, summary: `Removed the shift template ${template.name}` },
    });
    return successResponse({ _id: template._id });
  },
);
