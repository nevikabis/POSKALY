import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { expireStoreCredit, releaseStaleStoreCreditHolds } from "@/lib/store-credit/store-credit";

/**
 * Store credit's housekeeping: lots past their expiry date leave the balance
 * (an expire row each), and holds no sale settled within their time go back
 * to the customer. Both are safe to run twice: each lot and each hold is
 * claimed by a conditional write before it moves.
 */
export const GET = withCronRun("store-credit", async () => {
  const released = await releaseStaleStoreCreditHolds();
  const expired = await expireStoreCredit();
  return NextResponse.json({ success: true, data: { released, expired } });
});
