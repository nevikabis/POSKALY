import { withApi } from "@/lib/api/handler";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { canAccessLocation } from "@/lib/access/scope";
import { isDay } from "@/lib/dates/business-time";
import { daySummary } from "@/lib/dashboard/day-summary";
import { DAY_SUMMARY_PERMISSIONS } from "@/lib/dashboard/day-summary-access";
import { reportClock, reportViewerOf } from "@/lib/reports/report-context";

/**
 * GET /api/reports/day-summary?from=&to=&location=
 *
 * The header's "Today's summary": today when no days are given. Any of the
 * reports keys opens it; each part then asks for its own report's key.
 */
export const GET = withApi(
  { auth: "user", permission: DAY_SUMMARY_PERMISSIONS, rateLimit: { action: "reports:read", preset: "moderate" } },
  async ({ request, session }) => {
    const search = new URL(request.url).searchParams;
    const clock = await reportClock();
    const from = search.get("from") || clock.today;
    const to = search.get("to") || from;
    if (!isDay(from) || !isDay(to) || from > to || to > clock.today) {
      throw new ValidationError({ period: ["Pick days up to today, the first not after the last"] });
    }
    const viewer = reportViewerOf(session.user);
    const location = search.get("location") || null;
    if (location && !canAccessLocation(viewer.scope, location)) {
      throw new AuthorizationError("You do not have access to this branch");
    }
    return successResponse(await daySummary({ viewer, clock, locationId: location, period: { key: "custom", from, to } }));
  },
);
