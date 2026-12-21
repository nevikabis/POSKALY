import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { createShift } from "@/lib/hr/roster";
import { ShiftCreateSchema } from "@/lib/hr/roster-schemas";

/**
 * POST /api/hr/roster/shifts — a draft shift on the roster (§4.5,
 * `hr.manage_roster`): times as minutes of its first day on the branch's
 * clock; an end at or before the start runs into the next day. Answers the
 * shift and what the publish check finds for it now. Drafts are not audited:
 * nobody sees them until the week is published, which is.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:roster:shift", preset: "moderate" },
    idempotency: { routeId: "hr.roster.shift.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, ShiftCreateSchema);
    return createdResponse(await createShift(session.user, body));
  },
);
