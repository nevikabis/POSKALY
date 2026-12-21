import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { coresOn, vehiclesOn } from "@/lib/auto-parts/auto-parts-access";
import { postUnpostedCoreDepositEvents } from "@/lib/auto-parts/core-deposits/core-deposit-postings";
import { forfeitDueCoreDeposits } from "@/lib/auto-parts/core-deposits/core-deposits";
import { runServiceReminders } from "./service-reminders";

/**
 * BT P Auto Parts (D-777), BT port wave 2: the daily auto parts run on Posify's port-jobs cron (lib/port-shims/jobs.ts,
 * GET /api/cron/port-jobs) in place of posmic's pg-boss fan-out: the service reminders that fell due (only while
 * `autoparts.vehicles` is the shop's), the core deposits past their deadline forfeited and every deposit row not yet
 * posted posted (while `autoparts.cores` is). Each step is safe to run more than once a day.
 */
const AUTO_PARTS_DAILY = "auto-parts.daily";

registerJobHandler(AUTO_PARTS_DAILY, { parse: (value) => value as { at?: string } }, async ({ at }) => {
  if (!(await vehiclesOn()) && !(await coresOn())) return;
  const settings = await getSettingsLean();
  const today = businessDay(at ? new Date(at) : new Date(), resolveTimeZone(settings.general?.timezone));
  if (await vehiclesOn()) await runServiceReminders(today);
  if (await coresOn()) {
    await forfeitDueCoreDeposits(today);
    await postUnpostedCoreDepositEvents();
  }
});
registerTenantFanOut({ key: "auto-parts-daily", job: AUTO_PARTS_DAILY, cron: "15 * * * *" });

/** posmic's `registerAutoPartsJobs`: registering happens on import. */
export function registerAutoPartsJobs(): void {}
