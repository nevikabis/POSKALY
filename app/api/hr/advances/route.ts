import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { giveAdvance, listAdvances } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { AdvanceListQuerySchema, AdvanceSchema } from "@/lib/hr/pay-schemas";

/** GET /api/hr/advances — advances given to employees, each with what was taken back and what is left (P27). */
export const GET = withApi(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:advances:list", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const query = validateQuery(request, AdvanceListQuerySchema);
    return successResponse(await listAdvances(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/hr/advances — an advance given from cash, a bank or Cash in transit; the same Idempotency-Key gives it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:advances:give", preset: "moderate" },
    // Demo (P38): an advance is money in the books, kept as the demo shows it.
    demo: "block-mutations",
    idempotency: { routeId: "hr.advances.give", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, AdvanceSchema);
    const advance = await giveAdvance({ ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ advance });
  },
);
