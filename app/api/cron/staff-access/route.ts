import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runStaffAccessJob } from "@/lib/auth/staff-access-job";

/**
 * Staff access, hourly (roles review 14): tells the people who manage someone
 * that their access ends within a few days, and logs an access end that has
 * passed and signs that person out everywhere. Safe to run twice: each notice
 * and each end is claimed before it is sent or logged
 * (lib/auth/staff-access-job.ts).
 */
export const GET = withCronRun("staff-access", async () => {
  const result = await runStaffAccessJob();
  return NextResponse.json({ success: true, data: result });
});
