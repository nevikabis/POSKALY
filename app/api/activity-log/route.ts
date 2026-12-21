import { paginatedResponse } from "@/lib/api/response";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { fetchActivityLogList } from "@/lib/activity-log/list";
import { ActivityLogQuerySchema } from "@/lib/activity-log/query";

/**
 * GET /api/activity-log
 *
 * The Activity Log, for whoever holds `activity.view`. The page reads the same
 * function with the same query string.
 *
 * Filters are validated, not cast: an unknown `action` or `resource` is a 400
 * rather than a query that silently matches nothing. A bare request reads the
 * last 30 days; a record's own history (`resource` + `resourceId`) passes
 * `date=all`. Named and picked days are the business timezone's.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: "activity.view",
    rateLimit: { action: "activity-log:list", preset: "lenient" },
  },
  async ({ request }) => {
    const query = validateQuery(request, ActivityLogQuerySchema);
    const list = await fetchActivityLogList(query);
    return paginatedResponse(list.items, list.page, list.limit, list.total);
  },
);
