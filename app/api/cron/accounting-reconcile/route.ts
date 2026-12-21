import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runScheduledReconcile } from "@/lib/cron/scheduled-reconcile";

/**
 * The nightly books check (G1's request to N1): `pnpm accounting:reconcile`
 * in its default mode, in process — the recovery rows drained, then every
 * journal a document is missing posted, then the customers' and suppliers'
 * balance caches rebuilt. It is the only net for a posting lost with its
 * process before `after()` ran. Posting is idempotent, so a run cut short by
 * its time budget posts nothing twice the next night, which starts again
 * from the oldest documents (the gift-card kinds first, R12:
 * lib/cron/scheduled-reconcile.ts).
 *
 * A difference only a rebuild can fix (G3: exit code 2 of the script) is not
 * a failure of the job: the people who keep the books are told to look at
 * the books check.
 */
export const GET = withCronRun("accounting-reconcile", async () => {
  const result = await runScheduledReconcile();
  return NextResponse.json({ success: true, data: result });
});
