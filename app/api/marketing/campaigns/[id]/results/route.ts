import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { campaignResults } from "@/lib/marketing/campaign-results";
import { segmentViewerOf } from "@/lib/marketing/segments";

type Params = { id: string };

/**
 * GET /api/marketing/campaigns/:id/results?days= — what a campaign came to
 * (docs/CRM_PLAN.md §4.6, P23): its counts by channel and state, the reasons
 * people were left out, the SMS parts billed and, for whoever may read sales,
 * who came back within `days` (default: Settings → Marketing). Counted from
 * the recipients themselves; reading only.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:campaigns:results", preset: "lenient" } },
  async ({ request, params, session }) => {
    const days = request.nextUrl.searchParams.get("days");
    const results = await campaignResults(params.id, segmentViewerOf(session.user), { days: days === null ? undefined : Number(days) });
    return successResponse({ results });
  },
);
