import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { campaignRecipientPage, isMessageChannel, isRecipientStatus } from "@/lib/marketing/campaign-results";

type Params = { id: string };

/**
 * GET /api/marketing/campaigns/:id/results/recipients?status=&channel=&page=
 * — who a campaign went to, a page at a time, by name: where it went, how it
 * stands and why anyone was left out (docs/CRM_PLAN.md §4.6).
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:campaigns:recipients", preset: "lenient" } },
  async ({ request, params }) => {
    const query = request.nextUrl.searchParams;
    const status = query.get("status");
    const channel = query.get("channel");
    const page = Number(query.get("page") ?? 1);
    const recipients = await campaignRecipientPage(params.id, {
      status: isRecipientStatus(status) ? status : undefined,
      channel: isMessageChannel(channel) ? channel : undefined,
      page: Number.isFinite(page) ? page : 1,
    });
    return successResponse({ recipients });
  },
);
