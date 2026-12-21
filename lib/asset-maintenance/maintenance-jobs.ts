import { ASSET_MAINTENANCE_DAILY, BUSINESS_STATUSES, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { getSettingsLean } from "../settings/settings-store";
import { postUnpostedMaintenanceCosts } from "./maintenance-postings";
import { maintenanceOn } from "./maintenance-store";
import { remindDueServices } from "./service-reminders";

/**
 * BT Wave 2 Lane H3 (D-785): the worker's side of the shared asset maintenance, registered by `registerCoreJobs`
 * (core/cron/jobs.ts).
 *
 *   asset-maintenance.daily   hourly fan-out to every business that runs, run at the shop's 8 in the morning (`localHour`):
 *                             the cost rows not yet posted are posted (always: a switch turned off later must not leave the
 *                             books short; each row posts once, `postUnpostedMaintenanceCosts`), and, while Settings →
 *                             Inventory "Asset maintenance" is on, the planned service that fell due is told once per due day
 *                             (service-reminders.ts). Inside the business's scope (runTenant).
 */
export async function runMaintenanceDaily(today: string): Promise<{ posted: number; reminded: number }> {
  const posted = await postUnpostedMaintenanceCosts();
  const reminded = (await maintenanceOn()) ? (await remindDueServices(today)).length : 0;
  return { posted, reminded };
}

export function registerAssetMaintenanceJobs(): void {
  registerJobHandler(ASSET_MAINTENANCE_DAILY, ASSET_MAINTENANCE_DAILY.schema, async ({ at, timezone }) => {
    await runMaintenanceDaily(businessDay(new Date(at), resolveTimeZone(timezone ?? (await getSettingsLean()).general?.timezone)));
  });
  registerTenantFanOut({ key: "asset-maintenance-daily", job: ASSET_MAINTENANCE_DAILY, cron: "20 * * * *", slotSeconds: 3600, localHour: 8, statuses: BUSINESS_STATUSES });
}

registerAssetMaintenanceJobs();
