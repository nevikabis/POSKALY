import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { hireCandidate } from "@/lib/hr/recruitment";
import { CandidateHireSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/**
 * POST — hires a candidate: the Add employee form, filled in from them, makes
 * their HR file through the Add employee path (joining checklist, probation
 * while it is on); their CV moves onto the file's documents. Takes
 * `hr.manage_employees` as well. The same Idempotency-Key hires once.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: ["hr.manage_recruitment", "hr.manage_employees"],
    permissionMode: "all",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.candidates.hire", required: true },
    rateLimit: { action: "hr:recruitment:candidates:hire", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, CandidateHireSchema);
    return createdResponse(await hireCandidate(hrActorOf(request, session), params.id, input));
  },
);
