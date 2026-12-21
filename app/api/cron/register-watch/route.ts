import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { registersLeftOpen } from "@/lib/notifications/scheduled-events";

/**
 * Registers still open past Settings → Notifications "Registers closed by"
 * (N1), to the managers of the branch and the cashier who opened it: once per
 * session per closing time.
 */
export const GET = withCronRun("register-watch", async () => {
  const sent = await registersLeftOpen();
  return NextResponse.json({ success: true, data: { sent } });
});
