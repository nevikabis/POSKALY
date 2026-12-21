import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { addCandidateEvent } from "@/lib/hr/recruitment";
import { CandidateEventSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/**
 * POST — a note on a candidate, or an interview: scores by criterion (an
 * appraisal form's, on its scale, or criteria typed in, 1 to 5) and a note.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.events" },
    rateLimit: { action: "hr:recruitment:candidates:events", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateEventSchema);
    return createdResponse({ event: await addCandidateEvent(hrActorOf(request, session), params.id, input) });
  },
);
