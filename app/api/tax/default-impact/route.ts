import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { defaultGroupImpact } from "@/lib/tax/tax-admin";

/**
 * GET /api/tax/default-impact — G10: how many products take their tax from
 * the business default (and which branches keep their own), so the Tax tab
 * can say what changing it re-taxes before it is saved.
 */
export const GET = withApi(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:default-impact", preset: "lenient" } },
  async () => successResponse({ impact: await defaultGroupImpact() }),
);
