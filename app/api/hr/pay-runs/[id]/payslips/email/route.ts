import { withApi } from "@/lib/api/handler";
import { ConflictError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayslipEmailSchema } from "@/lib/hr/pay-run-schemas";
import { loadPayRun, POSTED_RUN_STATUSES } from "@/lib/hr/pay-runs";
import { emailPayslips } from "@/lib/hr/payslip";

/** POST /api/hr/pay-runs/{id}/payslips/email — each payslip emailed to its person, once each (a payslip already sent is skipped). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:email", preset: "strict" },
    // Demo (P38): reaches outside the demo.
    demo: "block-mutations",
    idempotency: { routeId: "hr.pay-runs.email" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayslipEmailSchema);
    const actor = accountingActorOf(request, session);
    const run = await loadPayRun(params.id, actor, (await accountingContext()).timezone);
    if (!(POSTED_RUN_STATUSES as readonly string[]).includes(run.status)) throw new ConflictError("A payslip is made once the pay run is approved");
    return successResponse(await emailPayslips(run._id, { lineIds: body.lineIds ?? null }, actor));
  },
);
