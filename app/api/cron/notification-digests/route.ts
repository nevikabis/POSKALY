import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runNotificationDigests } from "@/lib/notifications/scheduled-events";

/**
 * The day's notification digests (N1): low stock per branch, purchase orders
 * past their expected date, supplier bills falling due, customers' dues and
 * expiring store credit. Called every hour; it does its work once the
 * business's clock passes Settings → Notifications "Daily digests from", and
 * each notice's dedupe key (its subject and its day or cycle) makes every
 * later call that day send nothing again.
 */
export const GET = withCronRun("notification-digests", async () => {
  const result = await runNotificationDigests();
  return NextResponse.json({ success: true, data: result });
});
