import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { employeeStatutory, setPfMemberFrom, statutoryEndPreview } from "@/lib/hr/statutory";
import { PfMemberFromSchema, StatutoryQuerySchema } from "@/lib/hr/statutory-schemas";

type Params = { id: string };

/**
 * GET /api/hr/employees/:id/statutory — the provident fund and gratuity cards
 * of the Pay tab (docs/HRM2_PLAN.md §4.8, §4.9): membership, balances, what
 * is vested and what gratuity has built up, with the ledgers. With
 * `?endDate=` what leaving on that day settles (the end-of-employment
 * dialog). Pay data, so `hr.view_pay`; 409 HR_FEATURE_OFF while both are off.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view_pay" }, async ({ request, session, params }) => {
  await assertHrOn();
  const { endDate } = validateQuery(request, StatutoryQuerySchema);
  const actor = hrActorOf(request, session);
  if (endDate) return successResponse({ preview: await statutoryEndPreview(actor, params.id, endDate) });
  return successResponse({ statutory: await employeeStatutory(actor, params.id) });
});

/** PATCH /api/hr/employees/:id/statutory — their provident fund membership set by hand, or back to the rule (`hr.manage_statutory`). */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_statutory",
    demo: "allow",
    idempotency: { routeId: "hr.employees.statutory" },
    rateLimit: { action: "hr:statutory:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("pf");
    const input = await validateBody(request, PfMemberFromSchema);
    await setPfMemberFrom(hrActorOf(request, session), params.id, input);
    return successResponse({ statutory: await employeeStatutory(hrActorOf(request, session), params.id) });
  },
);
