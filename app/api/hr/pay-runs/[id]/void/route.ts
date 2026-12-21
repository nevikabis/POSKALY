import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunVoidSchema } from "@/lib/hr/pay-run-schemas";
import { voidPayRun } from "@/lib/hr/pay-runs";

/** POST /api/hr/pay-runs/{id}/void — with no payment standing: its journals reversed, its hours, one-off lines and advances as before. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:void", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.pay-runs.void", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunVoidSchema);
    return successResponse({ payRun: await voidPayRun(params.id, body, accountingActorOf(request, session)) });
  },
);
