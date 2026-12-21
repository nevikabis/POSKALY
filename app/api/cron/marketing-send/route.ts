import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runMarketingSend } from "@/lib/marketing/campaign-send";

/**
 * Campaigns, every minute (docs/CRM_PLAN.md §4.6): starts the ones whose time
 * has come and sends the next batch of each, outside the quiet hours and
 * within the daily SMS cap (lib/marketing/campaign-send.ts). Safe to run
 * twice at once: each recipient is claimed before it is sent, and every
 * message has its campaign's dedupe key. Sends nothing on a demo (P22).
 */
export const GET = withCronRun("marketing-send", async () => {
  const result = await runMarketingSend();
  return NextResponse.json({ success: true, data: result });
});
