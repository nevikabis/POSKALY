import { BUSINESS_STATUSES, HOTEL_CHANNELS_PUSH, HOTEL_CHANNELS_SWEEP, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { postUnpostedAgentCommissions } from "../agents/agent-commissions";
import { hotelOn } from "../hotel-access";
import { postUnpostedChannelPayouts } from "./channel-payouts";
import { pushDirtyNights } from "./outbound";
// The inbound path and the hooks' listener ride with the worker too.
import "./inbound";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): the channel manager's jobs, registered by `registerCoreJobs` (core/cron/jobs.ts), inside the
 * business's scope (runTenant), only while the type's feature `hotel.pms` is the shop's:
 *
 *   hotel-channels.push    enqueued in the transaction of every change that moves availability, rates or restrictions: the dirty
 *                          nights sent to each connection (./outbound.ts)
 *   hotel-channels.sweep   every fifteen minutes: the nights a failed push left dirty sent again; the agent commissions and OTA
 *                          payouts no journal was written for posted (the recovery beside the accounting reconcile)
 */
export async function runHotelChannelsSweep(now: Date = new Date()): Promise<{ sent: number; failed: number; commissions: number; payouts: number }> {
  const pushed = await pushDirtyNights({ now });
  const commissions = await postUnpostedAgentCommissions(200, now);
  const payouts = await postUnpostedChannelPayouts(200, now);
  return { ...pushed, commissions, payouts };
}

export function registerHotelChannelJobs(): void {
  registerJobHandler(HOTEL_CHANNELS_PUSH, HOTEL_CHANNELS_PUSH.schema, async () => {
    if (!(await hotelOn())) return;
    await pushDirtyNights();
  });
  registerJobHandler(HOTEL_CHANNELS_SWEEP, HOTEL_CHANNELS_SWEEP.schema, async ({ at }) => {
    if (!(await hotelOn())) return;
    await runHotelChannelsSweep(new Date(at));
  });
  registerTenantFanOut({ key: "hotel-channels-sweep", job: HOTEL_CHANNELS_SWEEP, cron: "*/15 * * * *", slotSeconds: 900, statuses: BUSINESS_STATUSES });
}

registerHotelChannelJobs();
