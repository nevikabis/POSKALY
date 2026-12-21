import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { EmployeeUpdateSchema } from "@/lib/hr/employee-schemas";
import { getEmployee, updateEmployee } from "@/lib/hr/employees";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/** GET /api/hr/employees/:id — one HR file, through employeeView: only the tiers the caller holds (P4). */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ employee: await getEmployee(hrActorOf(request, session), params.id) });
});

/**
 * PATCH /api/hr/employees/:id — the work tier (`hr.manage_employees`), the
 * private tier with `hr.view_private` too. Name, phone and job title change
 * the login's too (writePersonFields). `version` refuses a stale save.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.employees.update" },
    rateLimit: { action: "hr:employees:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, EmployeeUpdateSchema);
    return successResponse({ employee: await updateEmployee(hrActorOf(request, session), params.id, input) });
  },
);
