import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runFanOuts } from "@/lib/port-shims/jobs";
// BT port wave 5: the appointments sweep (reminders, waiting-list offers, expiries).
import "@/lib/appointments/appointment-jobs";
// BT port wave 2: auto parts service reminders, core deposit forfeits and postings; stock reservations past their time.
import "@/lib/auto-parts/service-reminders/reminder-jobs";
// BT port wave 4: service jobs (SLA, missed visits, quote expiry) and installments (late fees, statuses, reminders).
import "@/lib/service-jobs/job-jobs";
import "@/lib/installments/installment-jobs";
// BT port wave 3: digital deliveries and revocations due (retries).
import "@/lib/digital/digital-jobs";

// BT port wave 6: asset maintenance (cost postings, due service), gym visits left open, memberships (expiry, reminders).
import "@/lib/asset-maintenance/maintenance-jobs";
import "@/lib/gym/access/gym-access-jobs";
import "@/lib/memberships/membership-jobs";
// BT port wave 9: the hotel's night audit, daily housekeeping and holds, and the channel push sweep.
import "@/lib/hotel/front-desk/night-audit-jobs";
import "@/lib/hotel/housekeeping/housekeeping-jobs";
import "@/lib/hotel/channels/channel-jobs";
// Catering port (posmic D-806): a catering event's instalment reminders.
import "@/lib/catering/payments/payment-jobs";
// --- rst-t4 --- restaurant orders for later (delivery and pickup) sent to the kitchen at their time.
import "@/lib/restaurant/delivery-jobs";

/**
 * BT port: the scheduled jobs ported from posmic's pg-boss fan-outs (lib/port-shims/jobs.ts). A wave that ports a
 * scheduled job imports its registering module here; each job runs once per call and is safe to run twice.
 */
export const GET = withCronRun("port-jobs", async () => {
  const data = await runFanOuts();
  return NextResponse.json({ success: true, data });
});
