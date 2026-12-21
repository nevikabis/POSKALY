import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { ChecklistStartSchema, getEmployeeChecklists, startEmployeeChecklist } from "@/lib/hr/checklists";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/** GET /api/hr/employees/:id/checklist — their joining and leaving checklists (P33). */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ checklists: await getEmployeeChecklists(hrActorOf(request, session), params.id) });
});

/** POST /api/hr/employees/:id/checklist — copies Settings → HR's list onto a file that has none of it yet. */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.employees.checklist.start" },
    rateLimit: { action: "hr:employees:checklist", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const { list } = await validateBody(request, ChecklistStartSchema);
    return successResponse({ checklists: await startEmployeeChecklist(hrActorOf(request, session), params.id, list) });
  },
);
