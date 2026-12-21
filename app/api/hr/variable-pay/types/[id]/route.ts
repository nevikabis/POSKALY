import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { updateVariablePayType } from "@/lib/hr/variable-pay";
import { VariablePayTypePatchSchema } from "@/lib/hr/variable-pay-schemas";

type Params = { id: string };

/**
 * PATCH /api/hr/variable-pay/types/:id — changes a type or switches it off
 * (`hr.manage_variable_pay`). How it works (its basis and section) is fixed
 * once it has entries.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.variable_pay.types.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayTypePatchSchema);
    return successResponse({ type: await updateVariablePayType(hrActorOf(request, session), params.id, body) });
  },
);
