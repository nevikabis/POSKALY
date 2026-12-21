import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { getCandidate, updateCandidate } from "@/lib/hr/recruitment";
import { CandidateUpdateSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/**
 * One candidate (docs/HRM2_PLAN.md §4.15).
 *
 * GET   — their details, their opening and their history: stage moves,
 *         notes, interviews with their scores, offer letters made.
 * PATCH — their details, with the `version` read; a phone or email matching
 *         someone else answers 409 `CANDIDATE_DUPLICATE` unless `allowDuplicate`.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.manage_recruitment" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("recruitment");
  return successResponse({ candidate: await getCandidate(hrActorOf(request, session), params.id) });
});

export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.update" },
    rateLimit: { action: "hr:recruitment:candidates:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateUpdateSchema);
    return successResponse({ candidate: await updateCandidate(hrActorOf(request, session), params.id, input) });
  },
);
