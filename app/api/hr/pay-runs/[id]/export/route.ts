import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { csvResponse } from "@/lib/exports/csv";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunFileQuerySchema } from "@/lib/hr/pay-run-schemas";
import { loadPayRun } from "@/lib/hr/pay-runs";
import { payRunFile } from "@/lib/hr/payroll-exports";

/** GET /api/hr/pay-runs/{id}/export?kind=bank|lines — the bank file (from the bank details kept at approval) or every payslip line, as CSV. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.run_payroll", rateLimit: { action: "hr:pay-runs:export", preset: "moderate" } },
  async ({ request, params, session }) => {
    await assertHrOn();
    const { kind } = validateQuery(request, PayRunFileQuerySchema);
    const actor = accountingActorOf(request, session);
    const { currency, timezone } = await accountingContext();
    const run = await loadPayRun(params.id, actor, timezone);
    const { filename, csv } = await payRunFile(run, kind, currency, actor);
    return csvResponse(filename, csv);
  },
);
