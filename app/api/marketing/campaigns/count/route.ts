import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { CampaignCountBodySchema, countCampaignAudience } from "@/lib/marketing/campaigns";
import { segmentViewerOf } from "@/lib/marketing/segments";

/**
 * POST /api/marketing/campaigns/count — the wizard's live count (CRM §4.6
 * step 4): how many customers an audience matches, and on each channel who
 * it would go to and who is left out, by reason. A read sent as a POST (the
 * audience is a body); it writes nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.view",
    rateLimit: { action: "marketing:campaigns:count", preset: "lenient" },
    demo: "allow",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CampaignCountBodySchema);
    return successResponse({ count: await countCampaignAudience(input, segmentViewerOf(session.user)) });
  },
);
