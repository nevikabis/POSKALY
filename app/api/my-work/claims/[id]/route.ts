import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ClaimUpdateSchema, updateMyClaim } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/my-work/claims/:id — one of their own draft claims changed (POST: My work answers GET and POST only). A claim that is not theirs reads as not there. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    rateLimit: { action: "my-work:claims:update", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.claims.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimUpdateSchema);
    return successResponse({ claim: await updateMyClaim(accountingActorOf(request, session), params.id, body) });
  },
);
