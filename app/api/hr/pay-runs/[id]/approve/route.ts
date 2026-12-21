import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { PayRunApproveSchema } from "@/lib/hr/approval-schemas";
import { approvePayRun } from "@/lib/hr/pay-runs";

/**
 * POST /api/hr/pay-runs/{id}/approve — the draft approved: its journals posted per branch, its hours locked, its advances taken back.
 * HRM2 (Q8): while pay runs need a second person, a run in review is approved by deciding its step (the lone Owner with a reason, Q9).
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.run_payroll",
    rateLimit: { action: "hr:pay-runs:approve", preset: "moderate" },
    // Demo (P38): approving posts to the books, kept as the demo shows it.
    demo: "block-mutations",
    idempotency: { routeId: "hr.pay-runs.approve", required: true },
  },
  async ({ request, params, session }) => {
    await assertHrOn();
    const body = await validateBody(request, PayRunApproveSchema);
    return successResponse({ payRun: await approvePayRun(params.id, body, accountingActorOf(request, session)) });
  },
);
