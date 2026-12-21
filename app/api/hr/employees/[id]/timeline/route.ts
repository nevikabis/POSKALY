import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { TimelineQuerySchema, employeeTimeline } from "@/lib/hr/employee-timeline";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET /api/hr/employees/:id/timeline?before= — the activity log's entries
 * about them, newest first (§4.13); private and pay entries only with the
 * keys that see them.
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse(await employeeTimeline(hrActorOf(request, session), params.id, validateQuery(request, TimelineQuerySchema)));
});
