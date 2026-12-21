import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { resumeCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/**
 * POST /api/marketing/campaigns/:id/resume — go on with a paused campaign. It
 * still sends nothing in the quiet hours or past the daily SMS cap.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:resume", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.resume" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => successResponse({ campaign: await resumeCampaign(params.id, campaignActorOf(request, session)) }),
);
