import { NextResponse } from "next/server";
import { processPendingEmailDeliveries } from "@/lib/email/email";
import { processPendingSmsDeliveries } from "@/lib/sms/sms";
import { withCronRun } from "@/lib/cron/health";

/**
 * Retries the notification outboxes: queued email and queued SMS. SMS rides
 * this job rather than getting its own so one schedule entry (a crontab or a
 * container cron calling this URL, see `config/cron.config.ts`) retries both,
 * and a business that never uses SMS is not told by the cron-health check
 * that a job it has no use for has "stopped".
 */
export const GET = withCronRun("email-deliveries", async () => {
  const [email, sms] = await Promise.all([
    processPendingEmailDeliveries(25),
    processPendingSmsDeliveries(25),
  ]);
  return NextResponse.json({ success: true, data: { ...email, sms } });
});
