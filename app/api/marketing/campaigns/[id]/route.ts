import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { CampaignPatchSchema, deleteCampaign, getCampaign, updateCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/** GET /api/marketing/campaigns/:id — one campaign, its audience and the engine's counts. */
export const GET = withApi<Params>({ auth: "user", permission: "marketing.view" }, async ({ params }) =>
  successResponse({ campaign: await getCampaign(params.id) }),
);

/** PATCH /api/marketing/campaigns/:id — change a campaign that has not started (409 once it has). */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:update", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.update" },
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, CampaignPatchSchema);
    return successResponse({ campaign: await updateCampaign(params.id, input, campaignActorOf(request, session)) });
  },
);

/** DELETE /api/marketing/campaigns/:id — a draft only; anything scheduled or sent is cancelled instead. */
export const DELETE = withApi<Params>(
  { auth: "user", permission: "marketing.send", rateLimit: { action: "marketing:campaigns:delete", preset: "moderate" } },
  async ({ request, session, params }) => {
    await deleteCampaign(params.id, campaignActorOf(request, session));
    return successResponse({ deleted: true });
  },
);
