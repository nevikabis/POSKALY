import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { EmployeePayslipsQuerySchema } from "@/lib/hr/pay-run-schemas";
import { employeePayslips } from "@/lib/hr/pay-runs";

/** GET /api/hr/pay-runs/payslips?employeeId= — one employee's payslips on approved pay runs (their file's Payslips tab). */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-runs:payslips", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const { employeeId } = validateQuery(request, EmployeePayslipsQuerySchema);
    return successResponse(await employeePayslips(employeeId, accountingViewerOf(session.user)));
  },
);
