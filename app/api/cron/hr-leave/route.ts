import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runHrLeaveJob } from "@/lib/hr/jobs/leave-job";

/**
 * HR, daily (docs/HRM_PLAN.md): see lib/hr/jobs/leave-job.ts. Answers
 * `skipped: "hr_off"` while Settings → HR is off; the run is still recorded,
 * because the schedule did fire.
 */
export const GET = withCronRun("hr-leave", async () => {
  const result = await runHrLeaveJob();
  return NextResponse.json({ success: true, data: result });
});
