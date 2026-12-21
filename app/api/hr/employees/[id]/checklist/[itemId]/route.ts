import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { ChecklistTickSchema, tickChecklistItem } from "@/lib/hr/checklists";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

/** PATCH /api/hr/employees/:id/checklist/:itemId — ticks a step done, or takes the tick off. */
export const PATCH = withApi<{ id: string; itemId: string }>(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "allow",
    rateLimit: { action: "hr:employees:checklist", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const { done } = await validateBody(request, ChecklistTickSchema);
    return successResponse({ checklists: await tickChecklistItem(hrActorOf(request, session), params.id, params.itemId, done) });
  },
);
