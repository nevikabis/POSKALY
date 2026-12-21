import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { closeAppraisalCycle, deleteAppraisalCycle, openAppraisalCycle, updateAppraisalCycle } from "@/lib/hr/appraisals";
import { AppraisalCycleActionSchema, AppraisalCycleUpdateSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/**
 * One appraisal round (docs/HRM2_PLAN.md §4.13).
 *
 * PATCH  — its name, form, dates, own review or group, while a draft.
 * POST   — `{ action: "open" }` makes one appraisal for each person in it
 *          and tells them; `{ action: "close" }` ends it.
 * DELETE — a draft made by mistake (refused on a demo, as every delete).
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_appraisals",
    idempotency: { routeId: "hr.appraisals.cycles.update" },
    rateLimit: { action: "hr:appraisals:cycles:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const input = await validateBody(request, AppraisalCycleUpdateSchema);
    return successResponse({ cycle: await updateAppraisalCycle(hrActorOf(request, session), params.id, input) });
  },
);

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_appraisals",
    idempotency: { routeId: "hr.appraisals.cycles.action" },
    rateLimit: { action: "hr:appraisals:cycles:action", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    const { action } = await validateBody(request, AppraisalCycleActionSchema);
    const actor = hrActorOf(request, session);
    return successResponse({ cycle: action === "open" ? await openAppraisalCycle(actor, params.id) : await closeAppraisalCycle(actor, params.id) });
  },
);

export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_appraisals", rateLimit: { action: "hr:appraisals:cycles:delete", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("appraisal");
    await deleteAppraisalCycle(hrActorOf(request, session), params.id);
    return successResponse({ removed: true });
  },
);
