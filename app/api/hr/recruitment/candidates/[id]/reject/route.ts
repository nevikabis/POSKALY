import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { rejectCandidate } from "@/lib/hr/recruitment";
import { CandidateRejectSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/**
 * POST — rejects a candidate, with the reason. Their details are erased by the
 * housekeeping job once Settings → HR's "Erase rejected candidates after" months pass.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.reject" },
    rateLimit: { action: "hr:recruitment:candidates:reject", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateRejectSchema);
    return successResponse({ candidate: await rejectCandidate(hrActorOf(request, session), params.id, input) });
  },
);
