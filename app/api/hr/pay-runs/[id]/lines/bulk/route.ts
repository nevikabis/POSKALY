import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { PayRunItemsSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { addPayRunItems } from "@/lib/hr/pay-runs";

/** POST /api/hr/pay-runs/:id/lines/bulk — one line given to the chosen people of a monthly draft, in one request (HRM2 §4.5). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:pay-runs:items", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.items.bulk" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, PayRunItemsSchema);
    return createdResponse({ payRun: await addPayRunItems(params.id, body, accountingActorOf(request, session)) });
  },
);
