import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunCreateSchema, PayRunListQuerySchema } from "@/lib/hr/pay-run-schemas";
import { createPayRun, listPayRuns } from "@/lib/hr/pay-runs";

/** GET /api/hr/pay-runs — pay runs, newest period first, with their totals (P25). */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-runs:list", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const query = validateQuery(request, PayRunListQuerySchema);
    return successResponse(await listPayRuns(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/hr/pay-runs — a draft pay run for a period, worked out at once; the same Idempotency-Key makes it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:create", preset: "moderate" },
    // Demo (P38): a draft posts nothing; approving and paying are what the demo keeps as it is.
    demo: "allow",
    idempotency: { routeId: "hr.pay-runs.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunCreateSchema);
    const payRun = await createPayRun({ ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ payRun });
  },
);
