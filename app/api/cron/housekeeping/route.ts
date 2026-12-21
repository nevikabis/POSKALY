import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runHousekeeping } from "@/lib/cron/housekeeping";

/**
 * The daily clean-up (N1): delivery logs past Settings → Email / SMS "keep
 * the log for", spent idempotency keys and rate-limit counters, old
 * notifications. Only those (lib/cron/housekeeping.ts): never a journal, a
 * stock movement, a sale or any other business document.
 */
export const GET = withCronRun("housekeeping", async () => {
  const result = await runHousekeeping();
  return NextResponse.json({ success: true, data: result });
});
