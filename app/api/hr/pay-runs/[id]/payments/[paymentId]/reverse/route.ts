import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { reversePayRunPayment } from "@/lib/hr/pay-run-payments";
import { ReasonSchema } from "@/lib/hr/pay-run-schemas";

/** POST /api/hr/pay-runs/{id}/payments/{paymentId}/reverse — a payment undone with a reason (its mirror journal, dated now). */
export const POST = withApi<{ id: string; paymentId: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "accounting.reverse"],
    permissionMode: "all",
    rateLimit: { action: "hr:pay-runs:reverse", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.pay-runs.payment-reverse", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ReasonSchema);
    return successResponse({ payRun: await reversePayRunPayment(params.id, params.paymentId, body, accountingActorOf(request, session)) });
  },
);
