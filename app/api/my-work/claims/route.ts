import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { ClaimInputSchema, claimSetup, createMyClaim, myClaims } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * GET  /api/my-work/claims — the signed-in person's own expense claims, and what the form needs.
 * POST /api/my-work/claims — a new claim of their own, kept as a draft or sent at once
 *                            (docs/HRM2_PLAN.md §4.18). No permission: the person is found by their session.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:claims", preset: "lenient" } }, async ({ session }) => {
  await assertHrOn();
  await assertHrFeature("claims");
  const viewer = accountingViewerOf(session.user);
  const [claims, setup] = await Promise.all([myClaims(viewer), claimSetup(viewer, "owner")]);
  return successResponse({ claims, setup });
});

export const POST = withApi(
  {
    auth: "user",
    rateLimit: { action: "my-work:claims:create", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "my-work.claims.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    const body = await validateBody(request, ClaimInputSchema);
    const claim = await createMyClaim(accountingActorOf(request, session), { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) });
    return createdResponse({ claim });
  },
);
