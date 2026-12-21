import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { CampaignTestBodySchema, sendCampaignTest } from "@/lib/marketing/campaign-send";

/**
 * POST /api/marketing/campaigns/test — "Send me a test" (CRM P16e): an offer
 * template as a customer would get it, to the caller's own phone and email.
 * Kept in no customer's history and counted toward no limit.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:campaigns:test", preset: "strict" },
    idempotency: { routeId: "marketing.campaigns.test" },
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CampaignTestBodySchema);
    return successResponse({ results: await sendCampaignTest(input, { userId: session.user.id }) });
  },
);
