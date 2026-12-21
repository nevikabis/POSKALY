import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { pauseCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/** POST /api/marketing/campaigns/:id/pause — stop a sending campaign at its next batch, until it is resumed. */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:pause", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.pause" },
  },
  async ({ request, session, params }) => successResponse({ campaign: await pauseCampaign(params.id, campaignActorOf(request, session)) }),
);
