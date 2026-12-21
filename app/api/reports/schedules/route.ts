import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { AuthorizationError } from "@/lib/api/errors";
import { canReadReport, reportEntry } from "@/lib/reports/report-catalog";
import { createReportSchedule, listReportSchedules, ReportScheduleInputSchema } from "@/lib/reports/report-schedules";

export const GET = withApi({ auth: "user", permission: "reports.*" }, async () => successResponse({ schedules: await listReportSchedules() }));
export const POST = withApi({ auth: "user", permission: "reports.*", demo: "block-mutations", rateLimit: { action: "report-schedules:create", preset: "moderate" }, idempotency: { routeId: "report-schedules.create" } }, async ({ request, session }) => {
  const input = await validateBody(request, ReportScheduleInputSchema);
  if (!canReadReport(session.user.permissions, reportEntry(input.reportKey))) throw new AuthorizationError("You may not schedule this report");
  return createdResponse({ schedule: await createReportSchedule(input, session.user.id) });
});
