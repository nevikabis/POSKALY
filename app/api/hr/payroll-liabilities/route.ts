import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { LiabilityListQuerySchema, LiabilityPaymentSchema } from "@/lib/hr/pay-run-schemas";
import { createLiabilityPayment, listLiabilityPayments } from "@/lib/hr/payroll-liabilities";

/** GET /api/hr/payroll-liabilities — payments of what payroll kept back (tax, pension…), and what is still owed. */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:payroll-liabilities:list", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const query = validateQuery(request, LiabilityListQuerySchema);
    return successResponse(await listLiabilityPayments(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/hr/payroll-liabilities — deductions paid out to whom they are owed, from cash or a bank. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:payroll-liabilities:create", preset: "moderate" },
    demo: "block-mutations",
    idempotency: { routeId: "hr.payroll-liabilities.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, LiabilityPaymentSchema);
    const payment = await createLiabilityPayment({ ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ payment });
  },
);
