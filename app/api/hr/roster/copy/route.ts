import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { copyPreviousWeek } from "@/lib/hr/roster";
import { RosterWeekBody } from "@/lib/hr/roster-schemas";

/**
 * POST /api/hr/roster/copy — "Copy last week" (§4.5, `hr.manage_roster`):
 * the shifts of the week before at the branch as drafts of `week`, leaving
 * out who has left, is on leave or already has the shift, and listing them.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_roster",
    demo: "allow",
    rateLimit: { action: "hr:roster:copy", preset: "moderate" },
    idempotency: { routeId: "hr.roster.copy" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const body = await validateBody(request, RosterWeekBody);
    const result = await copyPreviousWeek(session.user, { locationId: body.locationId, day: body.week });
    if (result.created > 0) {
      await audit(createAuditContext(request, session), {
        action: "BULK_ACTION",
        resource: "hrShift",
        changes: { summary: `Copied ${result.created} shifts from the week before as drafts` },
        metadata: { locationId: body.locationId, week: body.week ?? null, created: result.created, skipped: result.skipped.length },
      });
    }
    return successResponse(result);
  },
);
