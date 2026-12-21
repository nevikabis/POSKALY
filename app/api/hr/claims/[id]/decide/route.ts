import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ClaimDecisionSchema, decideClaim } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/hr/claims/:id/decide — a pending claim approved, refused or sent back: the step it waits
 * at while claim approvals are on (docs/HRM2_PLAN.md §4.3; its manager on the file needs nothing but
 * hr.view), otherwise in one step by hr.approve_claims. Nobody decides their own.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:claims:decide", preset: "moderate" },
    // Demo (P38): approving only marks the claim (and puts it on the next draft); nothing is posted.
    demo: "allow",
    idempotency: { routeId: "hr.claims.decide" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimDecisionSchema);
    return successResponse({ claim: await decideClaim(accountingActorOf(request, session), params.id, body) });
  },
);
