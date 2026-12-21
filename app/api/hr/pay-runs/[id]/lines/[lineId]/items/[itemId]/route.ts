import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { removePayRunItem } from "@/lib/hr/pay-runs";

/** DELETE /api/hr/pay-runs/{id}/lines/{lineId}/items/{itemId} — a typed line taken off a draft (a worked-out one is changed where it comes from). */
export const DELETE = withApi<{ id: string; lineId: string; itemId: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:items", preset: "moderate" },
    // A draft's own line, not a record: the demo may take it off again.
    demo: "allow",
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    return successResponse({ payRun: await removePayRunItem(params.id, params.lineId, params.itemId, accountingActorOf(request, session)) });
  },
);
