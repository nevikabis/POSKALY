import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { TillRecordQuerySchema, employeeTillRecord } from "@/lib/hr/till-record";

/**
 * GET /api/hr/employees/:id/till-record?from=&to= — their record at the till
 * (drawers off the count, sales voided, refunds) for a period, the last 90
 * days by default. The figures take `sales.view` as well.
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ record: await employeeTillRecord(hrActorOf(request, session), params.id, validateQuery(request, TillRecordQuerySchema)) });
});
