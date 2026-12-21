import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { createOpening, listOpenings } from "@/lib/hr/recruitment";
import { OpeningSchema } from "@/lib/hr/recruitment-schemas";

/**
 * Job openings (docs/HRM2_PLAN.md §4.15), while Settings → HR switches
 * recruitment on. A branch-bound person sees and opens jobs at their branches.
 *
 * GET  — every opening, open first, with its candidates in the running and hired.
 * POST — a new opening.
 */
export const GET = withApi({ auth: "user", permission: "hr.manage_recruitment" }, async ({ request, session }) => {
  await assertHrOn();
  await assertHrFeature("recruitment");
  return successResponse({ openings: await listOpenings(hrActorOf(request, session)) });
});

export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.openings.create" },
    rateLimit: { action: "hr:recruitment:openings:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, OpeningSchema);
    return createdResponse({ opening: await createOpening(hrActorOf(request, session), input) });
  },
);
