import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { CampaignBodySchema, CampaignListQuerySchema, createCampaign, listCampaigns } from "@/lib/marketing/campaigns";

/** GET /api/marketing/campaigns — campaigns, newest first, by `status` and `kind`, a page at a time (CRM §4.6). */
export const GET = withApi({ auth: "user", permission: "marketing.view" }, async ({ request }) =>
  successResponse(await listCampaigns(validateQuery(request, CampaignListQuerySchema))),
);

/**
 * POST /api/marketing/campaigns — a draft campaign: a name, SMS and/or email,
 * an offer template and who it goes to. Nothing is sent until it is
 * scheduled or started.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:create", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CampaignBodySchema);
    return createdResponse({ campaign: await createCampaign(input, campaignActorOf(request, session)) });
  },
);
