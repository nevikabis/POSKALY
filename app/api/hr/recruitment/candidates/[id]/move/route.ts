import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { moveCandidate } from "@/lib/hr/recruitment";
import { CandidateMoveSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/**
 * POST — moves a candidate to another stage of the board (dragged, or picked).
 * Hired and rejected have their own routes; a rejected candidate moved to a
 * step is back in the running. Kept in their history.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.move" },
    rateLimit: { action: "hr:recruitment:candidates:move", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateMoveSchema);
    return successResponse({ candidate: await moveCandidate(hrActorOf(request, session), params.id, input) });
  },
);
