import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { cancelClaim, ClaimVersionSchema } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/hr/claims/:id/cancel — a claim withdrawn before it is paid back, by whoever made it or hr.approve_claims. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:claims:cancel", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.claims.cancel" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimVersionSchema);
    return successResponse({ claim: await cancelClaim(accountingActorOf(request, session), params.id, body) });
  },
);
