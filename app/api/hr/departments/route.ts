import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createDepartment, listDepartments } from "@/lib/hr/departments";
import { DepartmentCreateSchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/departments — the departments (P6), with how many files name each. */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async () => {
  await assertHrOn();
  return successResponse({ departments: await listDepartments() });
});

/** POST /api/hr/departments — one more; names are unique ignoring case. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.departments.create" },
    rateLimit: { action: "hr:departments:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const input = await validateBody(request, DepartmentCreateSchema);
    return createdResponse({ department: await createDepartment(hrActorOf(request, session), input) });
  },
);
