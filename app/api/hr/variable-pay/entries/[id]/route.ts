import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { cancelVariablePayEntry, updateVariablePayEntry } from "@/lib/hr/variable-pay";
import { VariablePayEntryPatchSchema } from "@/lib/hr/variable-pay-schemas";

type Params = { id: string };

/** PATCH /api/hr/variable-pay/entries/:id — changes a pending entry (`hr.manage_variable_pay`); a paid one is 409. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.variable_pay.entries.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayEntryPatchSchema);
    return successResponse({ entry: await updateVariablePayEntry(hrActorOf(request, session), params.id, body) });
  },
);

/** DELETE /api/hr/variable-pay/entries/:id — cancels a pending entry (`hr.manage_variable_pay`); it stays listed as cancelled. */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_variable_pay", rateLimit: { action: "hr:variable-pay:write", preset: "moderate" }, demo: "allow" },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    return successResponse({ entry: await cancelVariablePayEntry(hrActorOf(request, session), params.id) });
  },
);
