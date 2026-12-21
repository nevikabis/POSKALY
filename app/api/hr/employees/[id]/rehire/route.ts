import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { RehireSchema, rehireEmployee } from "@/lib/hr/employment";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/employees/:id/rehire — clears the end of their employment
 * (docs/HRM_PLAN.md P33): someone who has left starts again on a new first
 * day after the old last one; the checklists start again and their login's
 * access end date is removed (with `staff.suspend`). Blocked in the demo, as
 * ending is.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "block-mutations",
    idempotency: { routeId: "hr.employees.rehire" },
    rateLimit: { action: "hr:employees:rehire", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, RehireSchema);
    return successResponse({ result: await rehireEmployee(hrActorOf(request, session), params.id, input) });
  },
);
