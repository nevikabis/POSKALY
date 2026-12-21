import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { removeAttendanceWaiver } from "@/lib/hr/attendance-waivers";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/**
 * DELETE /api/hr/attendance-waivers/:id — takes a forgiven day back
 * (`hr.manage_attendance`); not on a day an approved pay run paid (409
 * `WAIVER_LOCKED`).
 */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "hr.manage_attendance", rateLimit: { action: "hr:waivers:write", preset: "moderate" }, demo: "allow" },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("lateRule");
    await removeAttendanceWaiver(hrActorOf(request, session), params.id);
    return successResponse({ deleted: true });
  },
);
