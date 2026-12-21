import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runHrHousekeepingJob } from "@/lib/hr/jobs/housekeeping-job";

/**
 * HR, daily (docs/HRM_PLAN.md): see lib/hr/jobs/housekeeping-job.ts. Answers
 * `skipped: "hr_off"` while Settings → HR is off; the run is still recorded,
 * because the schedule did fire.
 */
export const GET = withCronRun("hr-housekeeping", async () => {
  const result = await runHrHousekeepingJob();
  return NextResponse.json({ success: true, data: result });
});
