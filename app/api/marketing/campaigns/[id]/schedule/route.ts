import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { campaignActorOf } from "@/lib/marketing/campaign-actor";
import { CampaignScheduleBodySchema, scheduleCampaign } from "@/lib/marketing/campaigns";

type Params = { id: string };

/**
 * POST /api/marketing/campaigns/:id/schedule — send it at `scheduledAt`. A
 * time inside the quiet hours starts when they end (CRM P16a): the answer's
 * `startsAt` and `quietHours` say so.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:schedule", preset: "moderate" },
    idempotency: { routeId: "marketing.campaigns.schedule" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const { scheduledAt } = await validateBody(request, CampaignScheduleBodySchema);
    return successResponse(await scheduleCampaign(params.id, scheduledAt, campaignActorOf(request, session)));
  },
);
