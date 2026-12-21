import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { waiveAttendanceDay } from "@/lib/hr/attendance-waivers";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { WaiverSchema } from "@/lib/hr/variable-pay-schemas";

/**
 * POST /api/hr/attendance-waivers — forgives a day someone came late, left
 * early or was absent (docs/HRM2_PLAN.md Q13, `hr.manage_attendance`), with a
 * reason. Pay leaves it out while the late rule is on; the hours never
 * change. A day an approved pay run paid is 409 `WAIVER_LOCKED`.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_attendance",
    rateLimit: { action: "hr:waivers:write", preset: "moderate" },
    // Demo (P38): attendance is shown being worked.
    demo: "allow",
    idempotency: { routeId: "hr.attendance_waivers.create" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("lateRule");
    const body = await validateBody(request, WaiverSchema);
    return createdResponse({ waiver: await waiveAttendanceDay(hrActorOf(request, session), body) });
  },
);
