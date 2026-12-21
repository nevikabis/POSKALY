import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { createVariablePayType, listVariablePayTypes } from "@/lib/hr/variable-pay";
import { VariablePayTypeSchema } from "@/lib/hr/variable-pay-schemas";

/** GET /api/hr/variable-pay/types — the variable pay types, in order, each with its entries waiting (docs/HRM2_PLAN.md §4.6). */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:variable-pay:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    return successResponse(await listVariablePayTypes(hrActorOf(request, session)));
  },
);

/** POST /api/hr/variable-pay/types — a new type (`hr.manage_variable_pay`): by the day present, a shift label, the hour, or by hand. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.variable_pay.types.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayTypeSchema);
    return createdResponse({ type: await createVariablePayType(hrActorOf(request, session), body) });
  },
);
