import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { getEmployeePay, setPayDetails } from "@/lib/hr/pay-rates";
import { PayDetailsSchema } from "@/lib/hr/pay-schemas";

/** GET /api/hr/employees/{id}/pay — an employee's rates from a day on, pay lines, bank and tax details (hr.view_pay, P4). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay:read", preset: "lenient" } },
  async ({ params, session }) => {
    await assertHrOn();
    return successResponse({ pay: await getEmployeePay(params.id, accountingViewerOf(session.user)) });
  },
);

/** PATCH /api/hr/employees/{id}/pay — the bank account and tax ID pay is sent with; the activity log keeps the numbers as ••••1234. */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay:details", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.pay.details" },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayDetailsSchema);
    return successResponse({ pay: await setPayDetails(params.id, body, accountingActorOf(request, session)) });
  },
);
