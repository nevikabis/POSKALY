import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runGiftCardExpiry } from "@/lib/gift-cards/gift-card-expiry";

/**
 * Gift card expiry, daily (R7): reminds holders of cards with money on them
 * that expire soon, and, only while Settings → Gift cards books breakage,
 * empties expired cards into income. Safe to run twice: each reminder and
 * each card is claimed before it moves (lib/gift-cards/gift-card-expiry.ts).
 */
export const GET = withCronRun("gift-card-expiry", async () => {
  const result = await runGiftCardExpiry();
  return NextResponse.json({ success: true, data: result });
});
