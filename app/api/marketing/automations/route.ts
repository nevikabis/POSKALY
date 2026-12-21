import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listAutomations } from "@/lib/marketing/automations";

/**
 * GET /api/marketing/automations — the four messages posify sends by itself
 * (birthday, win-back, first purchase, tier up; CRM §4.8), each with its
 * switch, channels, template, hour or days, segment and what it has sent.
 */
export const GET = withApi(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:automations", preset: "lenient" } },
  async () => successResponse({ automations: await listAutomations() }),
);
