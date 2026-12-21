import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { drainAccountingRecoveries } from "@/lib/accounting/post-events";

/**
 * Postings that failed (Books check → Postings waiting), tried again as each
 * falls due (a minute after the failure, doubling, at most a day) instead of
 * at the nightly reconcile. A row is deleted only once its event posts, and
 * every journal's key comes from its document, so a run beside the reconcile,
 * or twice in a row, posts nothing twice.
 */
export const GET = withCronRun("accounting-recoveries", async () => {
  const result = await drainAccountingRecoveries();
  return NextResponse.json({ success: true, data: result });
});
