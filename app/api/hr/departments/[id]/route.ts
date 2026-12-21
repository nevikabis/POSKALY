import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { deleteDepartment, updateDepartment } from "@/lib/hr/departments";
import { DepartmentUpdateSchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/** PATCH /api/hr/departments/:id — rename, reorder, or retire (offered to nobody new). */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    idempotency: { routeId: "hr.departments.update" },
    rateLimit: { action: "hr:departments:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, DepartmentUpdateSchema);
    return successResponse({ department: await updateDepartment(hrActorOf(request, session), params.id, input) });
  },
);

/** DELETE /api/hr/departments/:id — removes it; the files that named it keep no department. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    rateLimit: { action: "hr:departments:remove", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await deleteDepartment(hrActorOf(request, session), params.id);
    return successResponse({ removed: true });
  },
);
