import { DIGITAL_FULFIL, DIGITAL_SWEEP, BUSINESS_STATUSES, registerJobHandler, registerTenantFanOut } from "@/lib/port-shims/jobs";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { postUnpostedRentalLines } from "@/lib/port-shims/later-waves";
import { runDueRentalWork } from "@/lib/port-shims/later-waves";
import { DIGITAL_GOODS_FEATURE } from "./digital-rules";
import { runDueFulfilments, runFulfilment } from "./fulfilment";
import { runDueRevocations, runRevocation } from "./revocation";
import { postUnpostedDigitalRows } from "./digital-postings";

/**
 * CG3 W3-T7: the worker's side of digital goods and rentals, registered by `registerCoreJobs` (join note, "Jobs").
 *
 *   digital.fulfil   one delivery (or one provider revocation), queued in the sale's or the return's transaction
 *   digital.sweep    every five minutes, per business: due retries, due revocations, rentals due and overdue
 */
export function registerDigitalJobs(): void {
  registerJobHandler(DIGITAL_FULFIL, DIGITAL_FULFIL.schema, async (payload) => {
    if (payload.revoke) await runRevocation(payload.fulfilmentId);
    else await runFulfilment(payload.fulfilmentId, { force: true });
  });
  registerJobHandler(DIGITAL_SWEEP, DIGITAL_SWEEP.schema, async ({ at }) => {
    const now = new Date(at);
    if (await tenantHasFeature(DIGITAL_GOODS_FEATURE)) {
      await runDueFulfilments(now);
      await runDueRevocations(now);
      // BT T5 (D-762): replacements and claim money back whose journal did not post after commit (the recovery).
      await postUnpostedDigitalRows(200, now);
    }
    await runDueRentalWork(now);
    // CG3 W3-J: the rental ledger's unposted rows (deposit, refund, fees) become journals (accounting/post-events.ts, event "rental").
    await postUnpostedRentalLines(200, now);
  });
  registerTenantFanOut({ key: "digital-sweep", job: DIGITAL_SWEEP, cron: "*/5 * * * *", slotSeconds: 300, statuses: BUSINESS_STATUSES });
}

// BT port wave 3: registered on import (the sale hooks, the digital routes and GET /api/cron/port-jobs import this file).
registerDigitalJobs();
