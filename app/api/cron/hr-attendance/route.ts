import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runHrAttendanceJob } from "@/lib/hr/jobs/attendance-job";

/**
 * HR, every hour (docs/HRM_PLAN.md): see lib/hr/jobs/attendance-job.ts. Answers
 * `skipped: "hr_off"` while Settings → HR is off; the run is still recorded,
 * because the schedule did fire.
 */
export const GET = withCronRun("hr-attendance", async () => {
  const result = await runHrAttendanceJob();
  return NextResponse.json({ success: true, data: result });
});
