import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { updateOpening } from "@/lib/hr/recruitment";
import { OpeningUpdateSchema } from "@/lib/hr/recruitment-schemas";

type Params = { id: string };

/** PATCH — changes a job opening: its words, its branch, or puts it on hold, closes or opens it again. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    demo: "allow",
    idempotency: { routeId: "hr.recruitment.openings.update" },
    rateLimit: { action: "hr:recruitment:openings:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const input = await validateBody(request, OpeningUpdateSchema);
    return successResponse({ opening: await updateOpening(hrActorOf(request, session), params.id, input) });
  },
);
