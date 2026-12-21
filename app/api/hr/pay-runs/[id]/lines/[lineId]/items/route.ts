import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunItemSchema } from "@/lib/hr/pay-run-schemas";
import { addPayRunItem } from "@/lib/hr/pay-runs";

/** POST /api/hr/pay-runs/{id}/lines/{lineId}/items — a line typed into one person's draft pay (a bonus, a correction, an absence). */
export const POST = withApi<{ id: string; lineId: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:items", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.items.add" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunItemSchema);
    return createdResponse({ payRun: await addPayRunItem(params.id, params.lineId, body, accountingActorOf(request, session)) });
  },
);
