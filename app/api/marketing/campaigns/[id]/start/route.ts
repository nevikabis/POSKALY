import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { afterResponse } from "@/lib/after-response";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { sendCampaignBatch } from "@/lib/marketing/campaign-send";
import { startCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/**
 * POST /api/marketing/campaigns/:id/start — "Send now" (CRM §4.6): fixes who
 * it goes to and sends the first batch once the answer is out, so a small
 * campaign does not wait for the cron. Inside the quiet hours it is scheduled
 * for their end instead (`sending: false`, `startsAt`).
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:start", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.start" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const result = await startCampaign(params.id, campaignActorOf(request, session));
    if (result.sending) afterResponse(() => sendCampaignBatch(result.campaign.id));
    return successResponse(result);
  },
);
