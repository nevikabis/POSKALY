import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { myAppraisalStep } from "@/lib/hr/appraisals";
import { MyAppraisalStepSchema } from "@/lib/hr/appraisal-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/**
 * POST /api/my-work/appraisals/:id — a step of one's own appraisal: one's
 * own review (`self`), or "I have read it" (`acknowledge`). Found by the
 * session: someone else's appraisal is not found.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    demo: "allow",
    idempotency: { routeId: "my-work.appraisals.step" },
    rateLimit: { action: "my-work:appraisals:step", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, MyAppraisalStepSchema);
    const who = { userId: session.user.id, name: session.user.name || session.user.email, audit: createAuditContext(request, session) };
    return successResponse({ appraisal: await myAppraisalStep(who, params.id, input) });
  },
);
