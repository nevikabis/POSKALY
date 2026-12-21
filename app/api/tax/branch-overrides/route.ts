import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { branchTaxSummaries } from "@/lib/tax/tax-admin";

/** GET /api/tax/branch-overrides — G14: the active branches, each with its default group and how many overrides it has. */
export const GET = withApi(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:overrides:branches", preset: "lenient" } },
  async () => successResponse({ branches: await branchTaxSummaries() }),
);
