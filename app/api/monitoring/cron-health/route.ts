import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { appBaseUrl } from "@/lib/app-url";
import { getCronJobsHealth } from "@/lib/cron/health";

/**
 * GET /api/monitoring/cron-health — every scheduled job, its schedule, when
 * it last ran and whether it keeps its schedule (N1), for Settings →
 * Maintenance's "Background jobs" panel. Reading it changes nothing: the
 * check is never itself a scheduled job (lib/cron/health.ts).
 */
export const GET = withApi({ auth: "user", permission: "settings.maintenance" }, async () => {
  return successResponse({ appUrl: appBaseUrl(), jobs: await getCronJobsHealth() });
});
