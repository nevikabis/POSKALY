import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { ClaimForSchema, ClaimListQuerySchema, claimSetup, createClaimFor, listClaims } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET  /api/hr/claims — HR → Claims (docs/HRM2_PLAN.md §4.18): the claims of the viewer's branches
 *                       (hr.approve_claims) and of their own team (as its manager on the file, Q5).
 * POST /api/hr/claims — a claim for someone without a login, made by their manager or hr.approve_claims.
 * `hr.view` opens it; the service decides whose claims each viewer sees.
 */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:claims", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("claims");
  const query = validateQuery(request, ClaimListQuerySchema);
  const viewer = accountingViewerOf(session.user);
  const [claims, setup] = await Promise.all([listClaims(viewer, query), claimSetup(viewer, "hr")]);
  return successResponse({ claims, setup });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.view",
    rateLimit: { action: "hr:claims:create", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.claims.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimForSchema);
    const claim = await createClaimFor(accountingActorOf(request, session), { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) });
    return createdResponse({ claim });
  },
);
