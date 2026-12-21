import { BUSINESS_STATUSES, MEMBERSHIPS_DAILY, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { runMembershipsDaily } from "./expiry";
import { sendMembershipReminders } from "./membership-messages";

/**
 * CG3 W3-T6: the worker's side of memberships and packages, registered by `registerCoreJobs` (core/cron/jobs.ts).
 *
 *   memberships.daily   each night at 01:00 on the business's clock, every business that runs: expired holdings, the revenue
 *                       unused visits still defer, unposted use revenue. The reminders it returns ("remind N days before")
 *                       are marked and recorded, then sent (membership-messages.ts: SMS and email; owner templates are W4-T3's).
 */
export function registerMembershipJobs(): void {
  registerJobHandler(MEMBERSHIPS_DAILY, MEMBERSHIPS_DAILY.schema, async ({ at }) => {
    const { reminders } = await runMembershipsDaily({ now: new Date(at) });
    await sendMembershipReminders(reminders);
  });
  registerTenantFanOut({ key: "memberships-daily", job: MEMBERSHIPS_DAILY, cron: "45 * * * *", slotSeconds: 3600, localHour: 1, statuses: BUSINESS_STATUSES });
}

registerMembershipJobs();
