import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { saveVariablePayGrid, variablePayGrid } from "@/lib/hr/variable-pay";
import { VariablePayGridQuery, VariablePayGridSchema } from "@/lib/hr/variable-pay-schemas";

/** GET /api/hr/variable-pay/grid?day= — one day's hand-given variable pay: people in rows, types in columns. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:variable-pay:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const query = validateQuery(request, VariablePayGridQuery);
    return successResponse(await variablePayGrid(hrActorOf(request, session), query));
  },
);

/** PUT /api/hr/variable-pay/grid — saves the cells typed into the grid (`hr.manage_variable_pay`): added, changed, or emptied and cancelled. */
export const PUT = withApi(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.variable_pay.grid.save", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayGridSchema);
    return successResponse(await saveVariablePayGrid(hrActorOf(request, session), body));
  },
);
