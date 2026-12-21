import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { addPayItem } from "@/lib/hr/pay-rates";
import { PayItemSchema } from "@/lib/hr/pay-schemas";

/** POST /api/hr/employees/{id}/pay/items — a recurring pay line: an allowance, a deduction or the business's own contribution, from a day on. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay:item", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay.item.add", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayItemSchema);
    return createdResponse({ pay: await addPayItem(params.id, body, accountingActorOf(request, session)) });
  },
);
