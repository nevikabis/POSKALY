import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ClaimVersionSchema, submitClaimFor } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/hr/claims/:id/submit — a draft made for someone without a login, sent for approval. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:claims:submit", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.claims.submit" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimVersionSchema);
    return successResponse({ claim: await submitClaimFor(accountingActorOf(request, session), params.id, body) });
  },
);
