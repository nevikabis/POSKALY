import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { EndEmploymentSchema, EndPreviewQuerySchema, endEmployment, previewEmploymentEnd } from "@/lib/hr/employment";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/**
 * GET /api/hr/employees/:id/end?endDate= — what ending their employment on
 * that day would do (docs/HRM_PLAN.md P33): later shifts and leave, open
 * swaps, the login, and with `hr.view_pay` their advances and the leave that
 * may be paid out.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.manage_employees" }, async ({ request, session, params }) => {
  await assertHrOn();
  const { endDate } = validateQuery(request, EndPreviewQuerySchema);
  return successResponse({ preview: await previewEmploymentEnd(hrActorOf(request, session), params.id, endDate) });
});

/**
 * POST /api/hr/employees/:id/end — ends their employment on their last day:
 * later shifts and leave cancelled (they hear), the leaving checklist, leave
 * paid out on the next pay run (`hr.run_payroll`), their login stopped at the
 * end of the day when the actor holds `staff.suspend`. Blocked in the demo:
 * it can stop a shared demo login.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "block-mutations",
    idempotency: { routeId: "hr.employees.end" },
    rateLimit: { action: "hr:employees:end", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, EndEmploymentSchema);
    return successResponse({ result: await endEmployment(hrActorOf(request, session), params.id, input) });
  },
);
