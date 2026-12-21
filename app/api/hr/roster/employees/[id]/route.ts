import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { employeeShifts } from "@/lib/hr/roster";
import { EmployeeShiftsQuery } from "@/lib/hr/roster-schemas";

type Params = { id: string };

/**
 * GET /api/hr/roster/employees/:id?from=&to= — one person's shifts for their
 * file's Shifts tab (`hr.view`): published and cancelled, drafts too for
 * `hr.manage_roster`, at the branches the viewer works at.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  const query = validateQuery(request, EmployeeShiftsQuery);
  return successResponse(await employeeShifts(session.user, { employeeId: params.id, from: query.from, to: query.to }));
});
