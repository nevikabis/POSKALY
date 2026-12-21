import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runDueReportSchedules } from "@/lib/reports/report-schedules";

export const GET = withCronRun("report-schedules", async () => NextResponse.json({ success: true, data: await runDueReportSchedules() }));
