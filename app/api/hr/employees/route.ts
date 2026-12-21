import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { EmployeeCreateSchema, EmployeeListQuerySchema } from "@/lib/hr/employee-schemas";
import { createEmployee, listEmployees } from "@/lib/hr/employees";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/employees — HR → Employees: the files the caller may see (a
 * branch-bound manager: those who work at their branches), by the list's
 * filters, a page at a time. The work tier only (docs/HRM_PLAN.md P4).
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  return successResponse(await listEmployees(hrActorOf(request, session), validateQuery(request, EmployeeListQuerySchema)));
});

/** POST /api/hr/employees — someone without a login (§4.2): a name, a home branch and a start date. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.employees.create" },
    rateLimit: { action: "hr:employees:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const input = await validateBody(request, EmployeeCreateSchema);
    return createdResponse({ employee: await createEmployee(hrActorOf(request, session), input) });
  },
);
