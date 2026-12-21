import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runHrNoticesJob } from "@/lib/hr/jobs/notices-job";

/**
 * HR, every hour (docs/HRM_PLAN.md): see lib/hr/jobs/notices-job.ts. Answers
 * `skipped: "hr_off"` while Settings → HR is off; the run is still recorded,
 * because the schedule did fire.
 */
export const GET = withCronRun("hr-notices", async () => {
  const result = await runHrNoticesJob();
  return NextResponse.json({ success: true, data: result });
});
