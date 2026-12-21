import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { ClaimPayBackSchema, payBackClaim } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/claims/:id/pay-back — an approved claim paid back once (docs/HRM2_PLAN.md Q26): on the
 * next pay run (a reimbursement one-off) or at once through the expense service (accounting.expenses
 * as well). 409 CLAIM_PAID when it already was.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.approve_claims",
    rateLimit: { action: "hr:claims:pay-back", preset: "moderate" },
    // Demo (P38): on the next run, as the demo shows; paying at once posts to the books, kept as they are.
    demo: "allow",
    idempotency: { routeId: "hr.claims.pay-back" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimPayBackSchema);
    const demoBlock = getDemoModeMutationResponse({ when: body.via === "direct" });
    if (demoBlock) return demoBlock;
    return successResponse({ claim: await payBackClaim(accountingActorOf(request, session), params.id, body) });
  },
);
