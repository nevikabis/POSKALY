import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { ProbationActionSchema, decideProbation, getProbation } from "@/lib/hr/probation";

type Params = { id: string };

/**
 * An HR file's probation (docs/HRM2_PLAN.md §4.10), while Settings → HR
 * switches it on.
 *
 * GET  — where it stands: the end, the reminder's day, whether leave is held.
 * POST — `set` (put on probation, or move its end), `confirm` (a date; leave
 *        held meanwhile is granted) or `extend` (a later end and a reason).
 *        "Did not pass" is End employment (`probationFailed`).
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("probation");
  return successResponse({ probation: await getProbation(hrActorOf(request, session), params.id) });
});

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    idempotency: { routeId: "hr.employees.probation" },
    rateLimit: { action: "hr:employees:probation", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("probation");
    const input = await validateBody(request, ProbationActionSchema);
    return successResponse({ probation: await decideProbation(hrActorOf(request, session), params.id, input) });
  },
);
