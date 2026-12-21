import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { addVariablePayEntry, listVariablePayEntries } from "@/lib/hr/variable-pay";
import { VariablePayEntryQuery, VariablePayEntrySchema } from "@/lib/hr/variable-pay-schemas";

/** GET /api/hr/variable-pay/entries?from=&to=&status=&employeeId=&typeId= — entries given by hand or by file; pending ones by default. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:variable-pay:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const query = validateQuery(request, VariablePayEntryQuery);
    return successResponse(await listVariablePayEntries(hrActorOf(request, session), query));
  },
);

/** POST /api/hr/variable-pay/entries — one entry of a hand-given type (`hr.manage_variable_pay`), waiting for the next pay run. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_variable_pay",
    rateLimit: { action: "hr:variable-pay:write", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.variable_pay.entries.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("variablePay");
    const body = await validateBody(request, VariablePayEntrySchema);
    return createdResponse({ entry: await addVariablePayEntry(hrActorOf(request, session), body) });
  },
);
