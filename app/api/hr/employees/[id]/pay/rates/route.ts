import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { setPayRate } from "@/lib/hr/pay-rates";
import { PayRateSchema } from "@/lib/hr/pay-schemas";

/**
 * POST /api/hr/employees/{id}/pay/rates — a pay rate from a day on (P23); a day that has one is replaced, a day an approved pay run paid is refused.
 * HRM2 §4.11: while pay changes are on, a rate replacing one already set is a proposal instead; whoever approves pay changes sets it at once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "hr.approve_pay_change"],
    permissionMode: "any",
    rateLimit: { action: "hr:pay:rate", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay.rate", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRateSchema);
    return successResponse({ pay: await setPayRate(params.id, body, accountingActorOf(request, session)) });
  },
);
