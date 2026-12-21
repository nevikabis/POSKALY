import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { ClaimUpdateSchema, getClaim, updateClaimFor } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET   /api/hr/claims/:id — one claim HR → Claims shows the viewer.
 * PATCH /api/hr/claims/:id — a draft made for someone without a login, changed by whoever may make it.
 */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:claims:one", preset: "lenient" } }, async ({ session, params }) => {
  await assertHrOn();
  await assertHrFeature("claims");
  return successResponse({ claim: await getClaim(params.id, accountingViewerOf(session.user)) });
});

export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:claims:update", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.claims.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimUpdateSchema);
    return successResponse({ claim: await updateClaimFor(accountingActorOf(request, session), params.id, body) });
  },
);
