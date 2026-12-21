import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { ReasonSchema } from "@/lib/hr/pay-run-schemas";
import { reverseLiabilityPayment } from "@/lib/hr/payroll-liabilities";

/** POST /api/hr/payroll-liabilities/{id}/reverse — a payment of deductions undone with a reason (its mirror journal, dated now). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: ["hr.run_payroll", "accounting.reverse"],
    permissionMode: "all",
    rateLimit: { action: "hr:payroll-liabilities:reverse", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.payroll-liabilities.reverse", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ReasonSchema);
    return successResponse({ payment: await reverseLiabilityPayment(params.id, body, accountingActorOf(request, session)) });
  },
);
