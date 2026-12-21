import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { cancelCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/** POST /api/marketing/campaigns/:id/cancel — stop a campaign for good: what went stays sent, what was waiting never goes. */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:cancel", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.cancel" },
  },
  async ({ request, session, params }) => successResponse({ campaign: await cancelCampaign(params.id, campaignActorOf(request, session)) }),
);
