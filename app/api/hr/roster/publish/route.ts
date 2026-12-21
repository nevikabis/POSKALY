import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { publishWeek } from "@/lib/hr/roster";
import { RosterWeekBody } from "@/lib/hr/roster-schemas";

/**
 * POST /api/hr/roster/publish — publishes every draft of the week at the
 * branch (§4.5, `hr.manage_roster`). An overlap refuses it all with 409 and
 * `{ blocking, warnings }` in the details; warnings come back with the
 * result. Everyone on the published shifts hears; the publish is audited.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:roster:publish", preset: "moderate" },
    idempotency: { routeId: "hr.roster.publish" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, RosterWeekBody);
    const result = await publishWeek(session.user, { locationId: body.locationId, day: body.week });
    if (result.published > 0) {
      await audit(createAuditContext(request, session), {
        action: "STATUS_CHANGE",
        resource: "hrShift",
        changes: { summary: `Published the roster for the week of ${result.weekStart}: ${result.published} shifts` },
        metadata: { locationId: body.locationId, weekStart: result.weekStart, published: result.published, warnings: result.warnings.length },
      });
    }
    return successResponse(result);
  },
);
