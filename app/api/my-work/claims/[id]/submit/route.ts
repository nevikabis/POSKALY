import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ClaimVersionSchema, submitMyClaim } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/my-work/claims/:id/submit — one of their own drafts sent for approval (409 CLAIM_OVER_LIMIT above the limit). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:claims:submit", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.claims.submit" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimVersionSchema);
    return successResponse({ claim: await submitMyClaim(accountingActorOf(request, session), params.id, body) });
  },
);
