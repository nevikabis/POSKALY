import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { cancelMyClaim, ClaimVersionSchema } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/my-work/claims/:id/cancel — one of their own claims withdrawn, any time before it is paid back. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:claims:cancel", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.claims.cancel" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimVersionSchema);
    return successResponse({ claim: await cancelMyClaim(accountingActorOf(request, session), params.id, body) });
  },
);
