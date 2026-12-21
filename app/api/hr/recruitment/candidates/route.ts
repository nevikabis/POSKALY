import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { createCandidate, listCandidates } from "@/lib/hr/recruitment";
import { CandidateCreateSchema, CandidateListQuerySchema } from "@/lib/hr/recruitment-schemas";

/**
 * Candidates (docs/HRM2_PLAN.md §4.15, E4): typed in by HR, never applied
 * from outside.
 *
 * GET  — the candidates, newest change first (`?openingId`, `?status`, `?q`).
 * POST — adds one. A phone or email matching someone kept already answers
 *        409 `CANDIDATE_DUPLICATE` naming them, unless `allowDuplicate`.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_recruitment" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("recruitment");
  const query = validateQuery(request, CandidateListQuerySchema);
  return successResponse({ candidates: await listCandidates(hrActorOf(request, session), query) });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.create" },
    rateLimit: { action: "hr:recruitment:candidates:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateCreateSchema);
    return createdResponse({ candidate: await createCandidate(hrActorOf(request, session), input) });
  },
);
